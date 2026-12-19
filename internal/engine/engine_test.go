// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package engine

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/dotandev/hintents/internal/rpc"
	"github.com/dotandev/hintents/internal/simulator"
)

const hash = "d6457090730bb467a532bcedf09185fafa65734b3716b86006f3e24f1c2cfac7"

type fakeRPC struct {
	tx     *rpc.TransactionResponse
	err    error
	approx []rpc.ApproximateEntry
}

func (f *fakeRPC) GetTransaction(context.Context, string) (*rpc.TransactionResponse, error) {
	return f.tx, f.err
}
func (f *fakeRPC) ResolveReplayState(context.Context, string, string) (map[string]string, []rpc.ApproximateEntry, error) {
	return map[string]string{"k": "v"}, f.approx, nil
}
func (f *fakeRPC) GetNetworkPassphrase() string { return "Test SDF Network ; September 2015" }

type fakeRunner struct {
	calls atomic.Int32
	delay time.Duration
	resp  *simulator.SimulationResponse
	last  *simulator.SimulationRequest
	mu    sync.Mutex
}

func (f *fakeRunner) Run(_ context.Context, req *simulator.SimulationRequest) (*simulator.SimulationResponse, error) {
	f.calls.Add(1)
	f.mu.Lock()
	f.last = req
	f.mu.Unlock()
	time.Sleep(f.delay)
	return f.resp, nil
}
func (f *fakeRunner) Close() error { return nil }

func newTestEngine(t *testing.T, tx *rpc.TransactionResponse, txErr error, resp *simulator.SimulationResponse) (*Engine, *fakeRunner) {
	t.Helper()
	runner := &fakeRunner{resp: resp, delay: 20 * time.Millisecond}
	e, err := New(Config{Clients: map[string]TxFetcher{"testnet": &fakeRPC{tx: tx, err: txErr}}, Runner: runner})
	if err != nil {
		t.Fatal(err)
	}
	return e, runner
}

var failedTx = &rpc.TransactionResponse{EnvelopeXdr: "env", ResultMetaXdr: "meta", LedgerSequence: 42, LedgerCloseTime: 1700000000, Successful: false}

func TestReplayPassesTheOnChainContext(t *testing.T) {
	e, runner := newTestEngine(t, failedTx, nil, &simulator.SimulationResponse{Status: "error", Error: "HostError: Error(Contract, #9)"})
	r, err := e.Replay(context.Background(), "testnet", strings.ToUpper(hash))
	if err != nil {
		t.Fatal(err)
	}
	if r.Hash != hash || r.Ledger != 42 || r.ReplayStatus != "error" || !r.Faithful || r.Cached {
		t.Fatalf("unexpected replay: %+v", r)
	}
	req := runner.last
	if req.LedgerSequence != 42 || req.Timestamp != 1700000000 || req.NetworkPassphrase == "" || req.LedgerEntries["k"] != "v" {
		t.Fatalf("request lost on-chain context: %+v", req)
	}
}

func TestReplayIsCachedAndShared(t *testing.T) {
	e, runner := newTestEngine(t, failedTx, nil, &simulator.SimulationResponse{Status: "error"})
	var wg sync.WaitGroup
	for i := 0; i < 5; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := e.Replay(context.Background(), "testnet", hash); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	if n := runner.calls.Load(); n != 1 {
		t.Fatalf("concurrent requests ran %d replays, want 1", n)
	}
	r, _ := e.Replay(context.Background(), "testnet", hash)
	if !r.Cached || runner.calls.Load() != 1 {
		t.Fatalf("second request was not served from cache")
	}
}

func TestReplayFlagsAnUnfaithfulReplay(t *testing.T) {
	e, _ := newTestEngine(t, failedTx, nil, &simulator.SimulationResponse{Status: "success"})
	r, err := e.Replay(context.Background(), "testnet", hash)
	if err != nil {
		t.Fatal(err)
	}
	if r.Faithful {
		t.Fatal("a replay that succeeds where the network failed must not be marked faithful")
	}
}

func TestReplayFlagsApproximateStateAsUnfaithful(t *testing.T) {
	cases := []struct {
		name     string
		approx   []rpc.ApproximateEntry
		faithful bool
	}{
		{
			name:     "contract data fallback marks unfaithful",
			approx:   []rpc.ApproximateEntry{{Key: "k1", Type: "ContractData"}},
			faithful: false,
		},
		{
			name:     "account fallback marks unfaithful",
			approx:   []rpc.ApproximateEntry{{Key: "k2", Type: "Account"}},
			faithful: false,
		},
		{
			name:     "code and ttl only stay faithful",
			approx:   []rpc.ApproximateEntry{{Key: "k3", Type: "ContractCode"}, {Key: "k4", Type: "Ttl"}},
			faithful: true,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			runner := &fakeRunner{resp: &simulator.SimulationResponse{Status: "error"}, delay: 1 * time.Millisecond}
			e, err := New(Config{
				Clients: map[string]TxFetcher{
					"testnet": &fakeRPC{tx: failedTx, approx: tc.approx},
				},
				Runner: runner,
			})
			if err != nil {
				t.Fatal(err)
			}
			r, err := e.Replay(context.Background(), "testnet", hash)
			if err != nil {
				t.Fatal(err)
			}
			if r.Faithful != tc.faithful {
				t.Fatalf("got Faithful=%v, want %v (approx=%+v)", r.Faithful, tc.faithful, tc.approx)
			}
			if len(r.ApproximateEntries) != len(tc.approx) {
				t.Fatalf("got %d approximate entries, want %d", len(r.ApproximateEntries), len(tc.approx))
			}
		})
	}
}

func TestReplayErrors(t *testing.T) {
	e, _ := newTestEngine(t, nil, errors.New("rpc: transaction not found"), nil)
	if _, err := e.Replay(context.Background(), "testnet", "xyz"); !errors.Is(err, ErrBadRequest) {
		t.Fatalf("bad hash: %v", err)
	}
	if _, err := e.Replay(context.Background(), "mainnet", hash); !errors.Is(err, ErrBadRequest) {
		t.Fatalf("unknown network: %v", err)
	}
	if _, err := e.Replay(context.Background(), "testnet", hash); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing transaction: %v", err)
	}
}

func TestCacheEvictsOldest(t *testing.T) {
	e, _ := newTestEngine(t, failedTx, nil, &simulator.SimulationResponse{Status: "error"})
	e.capacity = 2
	for _, k := range []string{"a", "b", "c"} {
		e.store(k, &Replay{Hash: k})
	}
	if _, ok := e.cache["a"]; ok || len(e.cache) != 2 {
		t.Fatalf("cache kept %d entries, oldest present: %v", len(e.cache), ok)
	}
}

func TestHTTP(t *testing.T) {
	e, _ := newTestEngine(t, failedTx, nil, &simulator.SimulationResponse{Status: "error", Error: "boom"})
	srv := httptest.NewServer(Handler(e, HTTPConfig{AllowedOrigins: []string{"https://guard.erstt.xyz"}, RatePerMinute: 3, Version: "test"}))
	defer srv.Close()

	get := func(path, origin string) *http.Response {
		req, _ := http.NewRequest(http.MethodGet, srv.URL+path, nil)
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return res
	}

	res := get("/v1/health", "")
	var health map[string]any
	_ = json.NewDecoder(res.Body).Decode(&health)
	if res.StatusCode != 200 || health["ok"] != true {
		t.Fatalf("health: %d %v", res.StatusCode, health)
	}

	res = get("/v1/replay/testnet/"+hash, "https://guard.erstt.xyz")
	if res.StatusCode != 200 || res.Header.Get("Access-Control-Allow-Origin") != "https://guard.erstt.xyz" {
		t.Fatalf("replay: %d, CORS %q", res.StatusCode, res.Header.Get("Access-Control-Allow-Origin"))
	}
	var r Replay
	_ = json.NewDecoder(res.Body).Decode(&r)
	if r.Error != "boom" {
		t.Fatalf("replay body: %+v", r)
	}

	res = get("/v1/replay/testnet/"+hash, "https://evil.example.com")
	if res.Header.Get("Access-Control-Allow-Origin") != "" {
		t.Fatal("CORS allowed an unlisted origin")
	}

	if res = get("/v1/replay/testnet/nothex", ""); res.StatusCode != 429 && res.StatusCode != 400 {
		t.Fatalf("bad hash: %d", res.StatusCode)
	}
	// The fourth replay request in this minute exceeds the budget of 3.
	if res = get("/v1/replay/testnet/"+hash, ""); res.StatusCode != 429 {
		t.Fatalf("rate limit: got %d, want 429", res.StatusCode)
	}
}

func TestHostMessage(t *testing.T) {
	wrapped := `SIM_EXECUTION_FAILED: : {"error_type":"HostError","message":"Host(HostError: Error(Contract, #2))","details":"x"}: : {"error_type":"HostError"}`
	msg, code := hostMessage(wrapped)
	if msg != "Host(HostError: Error(Contract, #2))" || code != "SIM_EXECUTION_FAILED" {
		t.Fatalf("got %q %q", msg, code)
	}
	if msg, _ := hostMessage("plain failure"); msg != "plain failure" {
		t.Fatalf("plain text changed: %q", msg)
	}
}
