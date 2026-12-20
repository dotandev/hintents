// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package simulator

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/dotandev/hintents/internal/rpc"
)

// GoldenFixture is a pinned, checked-in real transaction used by
// TestGoldenReplay (golden_replay_test.go) to assert that erst-sim's local
// replay matches what the network actually recorded. See ROADMAP.md §1.2.
//
// Every field needed to replay fully offline is captured explicitly,
// including ProtocolVersion — recorded for provenance even though
// TestGoldenReplay does not currently pass it to the simulator. The host
// accepts only its own linked protocol (confirmed by hand — an explicit
// older protocol is rejected as "too old for host", a newer one as the
// contract's protocol being newer than the host), so fixtures captured from
// the current chain tip (protocol 29) will record a ProtocolVersion the
// pinned host (27) can't actually be asked to honor yet. See
// goldenFixtureTargets below for why current, rather than historical,
// transactions are used.
type GoldenFixture struct {
	Network         string            `json:"network"`
	TxHash          string            `json:"tx_hash"`
	EnvelopeXdr     string            `json:"envelope_xdr"`
	ResultMetaXdr   string            `json:"result_meta_xdr"`
	LedgerSequence  uint32            `json:"ledger_sequence"`
	LedgerCloseTime int64             `json:"ledger_close_time"`
	ProtocolVersion uint32            `json:"protocol_version"`
	LedgerEntries   map[string]string `json:"ledger_entries"`
	Expected        GoldenExpected    `json:"expected"`
}

// GoldenExpected is the ground truth a replay is judged against. Scoped to
// status (success/fail) for now — see ROADMAP.md §1.2 and the plan behind
// this change for why richer event/state-diff comparisons aren't attempted
// yet (the ground-truth primitives for those aren't exported/shaped for this
// use today).
type GoldenExpected struct {
	Successful bool `json:"successful"`
}

type goldenFixtureTarget struct {
	network rpc.Network
	txHash  string
}

// goldenFixtureTargets are real, pinned testnet and mainnet transactions.
//
// Why current rather than historical transactions: Soroban RPC's getTransaction
// only retains result-meta XDR for a short rolling window, far shorter than
// Horizon's transaction history. Once a network's protocol moves past an older
// era, the XDR data needed to replay a transaction from that era has typically
// expired from RPC. See docs/REPLAY_FIDELITY.md §2.
//
// Mainnet capture requires ERST_GOLDEN_MAINNET_RPC to be set to a working
// mainnet Soroban RPC endpoint (Horizon no longer serves result_meta_xdr for
// mainnet transactions). When ERST_GOLDEN_MAINNET_RPC is unset, mainnet
// targets are skipped loudly during TestGenerateGoldenFixtures.
var goldenFixtureTargets = []goldenFixtureTarget{
	// --- Testnet: existing baseline fixtures ---
	// Clean success: on-chain succeeded, replay succeeds.
	{network: rpc.Testnet, txHash: "255181d413307b6e466f5b146f8d37d503f3b08207ccf2b0afe86f6a335d16c9"},
	// Clean failure: on-chain failed (archived contract-data entry, TTL
	// expired before replay), replay fails the same way.
	{network: rpc.Testnet, txHash: "f605fb6ad8d2d34f8ea0f6ad1832d2b1047ef17fad4ad1ea74f6b9d97f6eab11"},
	// Address-authenticated success (previously diverged before auth entries
	// and network passphrase were wired into the host).
	{network: rpc.Testnet, txHash: "4802624d9c980ab188a0a837419a22c2900febe094556e8cedf5e77363c97606"},

	// --- Testnet: Soroban failure kinds ---
	// Budget / resource limit exceeded (INVOKE_HOST_FUNCTION_RESOURCE_LIMIT_EXCEEDED).
	{network: rpc.Testnet, txHash: "e52663548cfe7f07abd293e583daacda1c42f2be5bca098d2cce367c33f0127f"},
	// Archived entry (needs restore): trying to access an archived contract data entry.
	{network: rpc.Testnet, txHash: "3551a99362919fb994b576f44c3b505bfa0ad9292d77c6ad8db7ee8c1c4b1b29"},
	// Authorization failure: Unauthorized function call for address.
	{network: rpc.Testnet, txHash: "30eca47c0e841efbcaad800adf70f3729099b8a234fc181a1af15b9c0a4826b8"},
	// Contract error (#[contracterror]): contract swap trapped with contract error.
	{network: rpc.Testnet, txHash: "02c6d46105857d9e12b26201d25c23425d790c3c6786914df4b116154ad5de3f"},
	// Insufficient refundable fee (INVOKE_HOST_FUNCTION_INSUFFICIENT_REFUNDABLE_FEE).
	{network: rpc.Testnet, txHash: "5167ed71352ac02cfb24e2077ae07de960a52e301951571a33fe070cc0553961"},
	// SAC native transfer below reserve ("resulting balance is not within the allowed range").
	{network: rpc.Testnet, txHash: "6a5df0c76e32f5ce1e185097f8c7f0406ddbbc8fe05616154601b194556e8924"},

	// --- Testnet: additional successes ---
	// SAC transfer success.
	{network: rpc.Testnet, txHash: "3f23df5ff635d7bf1ac2a494072e6e6be7ef0aa9061c497c593772d963a1908c"},
	// Cross-contract call success (DEX swap invoking token transfer).
	{network: rpc.Testnet, txHash: "a8a667d036ea84749b6a06d4c39592468f42bde7690194695856d11c94634d68"},

	// --- Mainnet: successes and failure (captured via ERST_GOLDEN_MAINNET_RPC) ---
	// Mainnet success 1.
	{network: rpc.Mainnet, txHash: "3942f520b2519ee59e91a0281762f39dff5e14a2cfb15f2bed5eedc3106da585"},
	// Mainnet success 2.
	{network: rpc.Mainnet, txHash: "a129b5c660f6b2de06b787b51cb88c050a5c0fd847e67b78cacb2c9a86c468cb"},
	// Mainnet failure 1.
	{network: rpc.Mainnet, txHash: "6a65026ef6cec2572e7165dc8a796498d38ba36e69963fb390ec65d51480e9d1"},
}

// fetchMainnetResultMeta queries Soroban RPC's getTransaction directly for
// resultMetaXdr, because Horizon no longer populates result_meta_xdr for
// mainnet transactions.
func fetchMainnetResultMeta(ctx context.Context, rpcURL, txHash string) (string, error) {
	payload, err := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "getTransaction",
		"params":  map[string]string{"hash": txHash},
	})
	if err != nil {
		return "", fmt.Errorf("marshal getTransaction request: %w", err)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, rpcURL, bytes.NewReader(payload))
	if err != nil {
		return "", fmt.Errorf("create getTransaction request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", fmt.Errorf("soroban RPC getTransaction: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return "", fmt.Errorf("read getTransaction response: %w", err)
	}

	var rpcResp struct {
		Result *struct {
			Status        string `json:"status"`
			ResultMetaXdr string `json:"resultMetaXdr"`
		} `json:"result"`
		Error *struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(body, &rpcResp); err != nil {
		return "", fmt.Errorf("unmarshal getTransaction response: %w", err)
	}
	if rpcResp.Error != nil {
		return "", fmt.Errorf("soroban RPC error: %s", rpcResp.Error.Message)
	}
	if rpcResp.Result == nil || rpcResp.Result.ResultMetaXdr == "" {
		return "", fmt.Errorf("soroban RPC getTransaction returned no resultMetaXdr for %s", txHash)
	}
	return rpcResp.Result.ResultMetaXdr, nil
}

// TestGenerateGoldenFixtures captures goldenFixtureTargets from live RPC and
// writes them to testdata/golden/. This is the only code in the golden-replay
// suite that ever makes a network call; TestGoldenReplay (golden_replay_test.go)
// never does. Not run in CI.
//
// Run it with: GENERATE_GOLDEN_FIXTURES=1 go test -run TestGenerateGoldenFixtures ./internal/simulator/... -v
func TestGenerateGoldenFixtures(t *testing.T) {
	if os.Getenv("GENERATE_GOLDEN_FIXTURES") != "1" {
		t.Skip("Skipping golden fixture capture. Set GENERATE_GOLDEN_FIXTURES=1 to run (requires live network access).")
	}

	_, filename, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("failed to get current file path")
	}
	outDir := filepath.Join(filepath.Dir(filename), "..", "..", "testdata", "golden")
	if err := os.MkdirAll(outDir, 0o755); err != nil {
		t.Fatalf("failed to create %s: %v", outDir, err)
	}

	mainnetRPC := os.Getenv("ERST_GOLDEN_MAINNET_RPC")

	for _, target := range goldenFixtureTargets {
		target := target
		t.Run(fmt.Sprintf("%s_%s", target.network, target.txHash[:12]), func(t *testing.T) {
			opts := []rpc.ClientOption{rpc.WithNetwork(target.network)}
			if target.network == rpc.Mainnet {
				if mainnetRPC == "" {
					t.Skipf("Skipping mainnet fixture %s: ERST_GOLDEN_MAINNET_RPC is not set "+
						"(set ERST_GOLDEN_MAINNET_RPC to a mainnet Soroban RPC URL to capture mainnet fixtures)",
						target.txHash)
				}
				opts = append(opts, rpc.WithSorobanURL(mainnetRPC))
			}

			client, err := rpc.NewClient(opts...)
			if err != nil {
				t.Fatalf("failed to build RPC client: %v", err)
			}

			ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
			defer cancel()

			resp, err := client.GetTransaction(ctx, target.txHash)
			if err != nil {
				t.Fatalf("GetTransaction(%s): %v", target.txHash, err)
			}

			// Horizon no longer returns result_meta_xdr for mainnet transactions;
			// always read it from Soroban RPC getTransaction for mainnet.
			if target.network == rpc.Mainnet {
				metaXdr, err := fetchMainnetResultMeta(ctx, mainnetRPC, target.txHash)
				if err != nil {
					t.Fatalf("fetchMainnetResultMeta(%s): %v", target.txHash, err)
				}
				resp.ResultMetaXdr = metaXdr
			}

			ledgerEntries, err := client.ResolveReplayState(ctx, resp.EnvelopeXdr, resp.ResultMetaXdr)
			if err != nil {
				t.Fatalf("ResolveReplayState(%s): %v", target.txHash, err)
			}

			header, err := client.GetLedgerHeader(ctx, resp.LedgerSequence)
			if err != nil {
				t.Fatalf("GetLedgerHeader(%d): %v", resp.LedgerSequence, err)
			}

			fixture := GoldenFixture{
				Network:         string(target.network),
				TxHash:          target.txHash,
				EnvelopeXdr:     resp.EnvelopeXdr,
				ResultMetaXdr:   resp.ResultMetaXdr,
				LedgerSequence:  resp.LedgerSequence,
				LedgerCloseTime: resp.LedgerCloseTime,
				ProtocolVersion: header.ProtocolVersion,
				LedgerEntries:   ledgerEntries,
				Expected:        GoldenExpected{Successful: resp.Successful},
			}

			data, err := json.MarshalIndent(fixture, "", "  ")
			if err != nil {
				t.Fatalf("failed to marshal fixture: %v", err)
			}

			path := filepath.Join(outDir, fmt.Sprintf("%s_%s.json", target.network, target.txHash[:12]))
			if err := os.WriteFile(path, data, 0o644); err != nil {
				t.Fatalf("failed to write %s: %v", path, err)
			}
			t.Logf("wrote fixture %s (protocol %d, successful=%v, %d ledger entries)",
				path, fixture.ProtocolVersion, fixture.Expected.Successful, len(fixture.LedgerEntries))
		})
	}
}
