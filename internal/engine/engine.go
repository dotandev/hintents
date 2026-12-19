// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// Package engine replays confirmed transactions for the Erst engine API. It
// runs the same steps as `erst debug` (fetch, resolve the pre-state, replay
// in erst-sim) without the terminal output, and caches results: a confirmed
// transaction's replay never changes.
package engine

import (
	"container/list"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/dotandev/hintents/internal/rpc"
	"github.com/dotandev/hintents/internal/simulator"
)

// ErrNotFound means the RPC does not hold the transaction (unknown hash, or
// older than the RPC's retention window).
var ErrNotFound = errors.New("transaction not found")

// ErrBadRequest marks input errors (bad network or hash).
var ErrBadRequest = errors.New("bad request")

var txHash = regexp.MustCompile(`^[0-9a-f]{64}$`)

// Replay is what the engine returns for one transaction. Field names follow
// the simulator's JSON so clients can reuse its types.
type Replay struct {
	Network string `json:"network"`
	Hash    string `json:"hash"`
	Ledger  uint32 `json:"ledger"`
	// OnChainSuccess is what the network recorded; ReplayStatus is what the
	// local replay produced. They should agree; when they do not, the replay
	// is not a faithful reproduction and clients should say so.
	OnChainSuccess bool   `json:"on_chain_success"`
	ReplayStatus   string `json:"replay_status"`
	Faithful           bool                   `json:"faithful"`
	ApproximateEntries []rpc.ApproximateEntry `json:"approximate_entries,omitempty"`

	Error            string                      `json:"error,omitempty"`
	ErrorCode        string                      `json:"error_code,omitempty"`
	DiagnosticEvents []simulator.DiagnosticEvent `json:"diagnostic_events,omitempty"`
	Logs             []string                    `json:"logs,omitempty"`
	BudgetUsage      *simulator.BudgetUsage      `json:"budget_usage,omitempty"`
	StackTrace       *simulator.WasmStackTrace   `json:"stack_trace,omitempty"`
	SourceLocation   *simulator.SourceLocation   `json:"source_location,omitempty"`
	WasmOffset       *uint64                     `json:"wasm_offset,omitempty"`
	ProtocolVersion  *uint32                     `json:"protocol_version,omitempty"`
	DurationMs       int64                       `json:"duration_ms"`
	Cached           bool                        `json:"cached"`
}

// TxFetcher is the part of the RPC client the engine needs.
type TxFetcher interface {
	GetTransaction(ctx context.Context, hash string) (*rpc.TransactionResponse, error)
	ResolveReplayState(ctx context.Context, envelopeXDR, resultMetaXDR string) (map[string]string, []rpc.ApproximateEntry, error)
	GetNetworkPassphrase() string
}

// Config configures an Engine.
type Config struct {
	// Clients per network name ("mainnet", "testnet", ...).
	Clients map[string]TxFetcher
	Runner  simulator.RunnerInterface
	// MaxConcurrent caps simultaneous replays (each runs an erst-sim process).
	MaxConcurrent int
	// CacheSize is the number of replays kept in memory.
	CacheSize int
}

// Engine replays transactions with bounded concurrency and an LRU cache.
type Engine struct {
	clients map[string]TxFetcher
	runner  simulator.RunnerInterface
	slots   chan struct{}

	mu       sync.Mutex
	cache    map[string]*list.Element
	order    *list.List
	capacity int
	inflight map[string]*call
}

type call struct {
	done chan struct{}
	res  *Replay
	err  error
}

type cacheEntry struct {
	key string
	val *Replay
}

// New returns an Engine.
func New(cfg Config) (*Engine, error) {
	if cfg.Runner == nil {
		return nil, fmt.Errorf("engine: a simulator runner is required")
	}
	if len(cfg.Clients) == 0 {
		return nil, fmt.Errorf("engine: at least one network client is required")
	}
	if cfg.MaxConcurrent <= 0 {
		cfg.MaxConcurrent = 2
	}
	if cfg.CacheSize <= 0 {
		cfg.CacheSize = 512
	}
	return &Engine{
		clients:  cfg.Clients,
		runner:   cfg.Runner,
		slots:    make(chan struct{}, cfg.MaxConcurrent),
		cache:    map[string]*list.Element{},
		order:    list.New(),
		capacity: cfg.CacheSize,
		inflight: map[string]*call{},
	}, nil
}

// Networks lists the networks the engine serves.
func (e *Engine) Networks() []string {
	out := make([]string, 0, len(e.clients))
	for n := range e.clients {
		out = append(out, n)
	}
	return out
}

// Replay replays one confirmed transaction. Concurrent requests for the same
// transaction share one replay.
func (e *Engine) Replay(ctx context.Context, network, hash string) (*Replay, error) {
	hash = strings.ToLower(strings.TrimSpace(hash))
	if !txHash.MatchString(hash) {
		return nil, fmt.Errorf("%w: a transaction hash is 64 hexadecimal characters", ErrBadRequest)
	}
	client, ok := e.clients[network]
	if !ok {
		return nil, fmt.Errorf("%w: unknown network %q", ErrBadRequest, network)
	}
	key := network + ":" + hash

	e.mu.Lock()
	if el, ok := e.cache[key]; ok {
		e.order.MoveToFront(el)
		r := *el.Value.(*cacheEntry).val
		e.mu.Unlock()
		r.Cached = true
		return &r, nil
	}
	if c, ok := e.inflight[key]; ok {
		e.mu.Unlock()
		select {
		case <-c.done:
			return c.res, c.err
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	c := &call{done: make(chan struct{})}
	e.inflight[key] = c
	e.mu.Unlock()

	c.res, c.err = e.replay(ctx, client, network, hash)
	e.mu.Lock()
	delete(e.inflight, key)
	if c.err == nil {
		e.store(key, c.res)
	}
	e.mu.Unlock()
	close(c.done)
	return c.res, c.err
}

func (e *Engine) replay(ctx context.Context, client TxFetcher, network, hash string) (*Replay, error) {
	start := time.Now()
	tx, err := client.GetTransaction(ctx, hash)
	if err != nil {
		if isNotFound(err) {
			return nil, ErrNotFound
		}
		return nil, fmt.Errorf("fetching transaction: %w", err)
	}
	entries, approx, err := client.ResolveReplayState(ctx, tx.EnvelopeXdr, tx.ResultMetaXdr)
	if err != nil {
		return nil, fmt.Errorf("resolving ledger state: %w", err)
	}

	select {
	case e.slots <- struct{}{}:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	defer func() { <-e.slots }()

	resp, err := e.runner.Run(ctx, &simulator.SimulationRequest{
		EnvelopeXdr:       tx.EnvelopeXdr,
		ResultMetaXdr:     tx.ResultMetaXdr,
		LedgerEntries:     entries,
		Timestamp:         tx.LedgerCloseTime,
		LedgerSequence:    tx.LedgerSequence,
		NetworkPassphrase: client.GetNetworkPassphrase(),
	})
	out := &Replay{Network: network, Hash: hash, Ledger: tx.LedgerSequence, OnChainSuccess: tx.Successful}
	if err != nil && resp == nil {
		// The runner reports a failing contract call as an error wrapping the
		// simulator's JSON; that is a replay result, not an engine failure.
		out.ReplayStatus = "error"
		out.Error, out.ErrorCode = hostMessage(err.Error())
	} else if resp != nil {
		out.ReplayStatus = resp.Status
		out.Error = resp.Error
		out.ErrorCode = resp.ErrorCode
		out.DiagnosticEvents = resp.DiagnosticEvents
		out.Logs = resp.Logs
		out.BudgetUsage = resp.BudgetUsage
		out.StackTrace = resp.StackTrace
		out.SourceLocation = resp.SourceLocation
		out.WasmOffset = resp.WasmOffset
		out.ProtocolVersion = resp.ProtocolVersion
	}
	out.ApproximateEntries = approx
	hasMutableApprox := false
	for _, entry := range approx {
		if entry.IsMutable() {
			hasMutableApprox = true
			break
		}
	}
	out.Faithful = (out.ReplayStatus == "success") == tx.Successful && !hasMutableApprox
	out.DurationMs = time.Since(start).Milliseconds()
	return out, nil
}

func (e *Engine) store(key string, r *Replay) {
	if el, ok := e.cache[key]; ok {
		el.Value.(*cacheEntry).val = r
		e.order.MoveToFront(el)
		return
	}
	e.cache[key] = e.order.PushFront(&cacheEntry{key: key, val: r})
	for e.order.Len() > e.capacity {
		last := e.order.Back()
		e.order.Remove(last)
		delete(e.cache, last.Value.(*cacheEntry).key)
	}
}

// hostMessage pulls the host's own message (error and event log) out of a
// runner error, which wraps the simulator's JSON reply and repeats it.
func hostMessage(text string) (message, code string) {
	code = "SIM_EXECUTION_FAILED"
	if i := strings.Index(text, `{"error_type"`); i >= 0 {
		var payload struct {
			ErrorType string `json:"error_type"`
			Message   string `json:"message"`
		}
		if json.NewDecoder(strings.NewReader(text[i:])).Decode(&payload) == nil && payload.Message != "" {
			return payload.Message, code
		}
	}
	return text, code
}

func isNotFound(err error) bool {
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "not found") || strings.Contains(msg, "not_found")
}
