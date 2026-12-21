// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package simulator

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	ierrors "github.com/dotandev/hintents/internal/errors"
	"github.com/dotandev/hintents/internal/rpc"
)

// goldenNetworkPassphrase returns the passphrase of the network a fixture was
// captured on, so the replay verifies authorization signatures against the
// same network id the real network did.
func goldenNetworkPassphrase(network string) string {
	switch rpc.Network(network) {
	case rpc.Mainnet:
		return rpc.MainnetConfig.NetworkPassphrase
	case rpc.Futurenet:
		return rpc.FuturenetConfig.NetworkPassphrase
	default:
		return rpc.TestnetConfig.NetworkPassphrase
	}
}

// knownLimitations maps a golden fixture's tx hash to why its replay is
// expected to diverge from the recorded on-chain outcome, for a reason this
// repo already knows about and has deliberately not fixed yet (tracked in
// ROADMAP.md §1.3, not something TestGoldenReplay's own scope covers). A
// fixture listed here is skipped rather than asserted on, with the reason
// printed so the skip is loud, not silent. The day the underlying gap is
// fixed, this fixture will no longer diverge, and the entry should be
// deleted — at which point TestGoldenReplay starts asserting on it like any
// other fixture.
//
// Empty since the simulator started handing each operation's authorization
// entries and source account to the host and binding signatures to the real
// network id: the two testnet fixtures that used to diverge with
// Auth/InvalidAction on require_auth now replay successfully, as on chain.
var knownLimitations = map[string]string{}

// TestGoldenReplay asserts that replaying each fixture in testdata/golden/
// through the real erst-sim binary produces the same success/failure outcome
// the network recorded (ROADMAP.md §1.2). It makes no network calls — every
// fixture is a static, pre-captured JSON file (see golden_capture_test.go for
// how they're produced).
//
// Unlike TestPerfRegression, this can't run against a MockRunner — testing
// the real simulator's behavior against real recorded outcomes is the whole
// point. So unlike most of this package's tests, it needs the actual
// erst-sim binary (via ERST_SIM_PATH or PATH), which the plain `go test
// ./...` invocation in ci.yml's `go` job never builds — only the dedicated
// `golden-replay` job does. It skips (not fails) when the binary isn't
// available, so `go test ./...` stays green everywhere else.
func TestGoldenReplay(t *testing.T) {
	_, filename, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("failed to get current file path")
	}
	fixtureDir := filepath.Join(filepath.Dir(filename), "..", "..", "testdata", "golden")

	fixturePaths, err := filepath.Glob(filepath.Join(fixtureDir, "*.json"))
	if err != nil {
		t.Fatalf("failed to glob fixtures in %s: %v", fixtureDir, err)
	}
	if len(fixturePaths) == 0 {
		t.Fatalf("no golden fixtures found in %s — run TestGenerateGoldenFixtures "+
			"(GENERATE_GOLDEN_FIXTURES=1) to populate it", fixtureDir)
	}

	runner, err := NewRunner("", false)
	if err != nil {
		if erstErr, ok := err.(*ierrors.ErstError); ok && erstErr.Code == ierrors.ErstSimulatorNotFound {
			t.Skipf("erst-sim binary not available (set ERST_SIM_PATH or build it "+
				"first to run this test for real): %v", err)
		}
		t.Fatalf("failed to resolve erst-sim runner: %v", err)
	}
	defer runner.Close()

	for _, path := range fixturePaths {
		path := path
		t.Run(filepath.Base(path), func(t *testing.T) {
			data, err := os.ReadFile(path)
			if err != nil {
				t.Fatalf("failed to read %s: %v", path, err)
			}

			var fixture GoldenFixture
			if err := json.Unmarshal(data, &fixture); err != nil {
				t.Fatalf("failed to parse %s: %v", path, err)
			}

			protocolRunner, binaryAvailable := runner.ForProtocol(fixture.ProtocolVersion)
			protocolVersion := fixture.ProtocolVersion
			if !binaryAvailable {
				protocolVersion = runner.ProtocolVersion
				if protocolVersion == 0 {
					protocolVersion = HostProtocolVersion
				}
				t.Logf("protocol-%d simulator binary unavailable; replaying with default host protocol %d",
					fixture.ProtocolVersion, protocolVersion)
			}
			if protocolRunner != runner {
				defer protocolRunner.Close()
			}

			req := &SimulationRequest{
				EnvelopeXdr:       fixture.EnvelopeXdr,
				ResultMetaXdr:     fixture.ResultMetaXdr,
				LedgerEntries:     fixture.LedgerEntries,
				Timestamp:         fixture.LedgerCloseTime,
				LedgerSequence:    fixture.LedgerSequence,
				NetworkPassphrase: goldenNetworkPassphrase(fixture.Network),
				ProtocolVersion:   &protocolVersion,
			}

			ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			defer cancel()

			// Runner.Run never returns (resp, nil) with a failure embedded in
			// resp.Status for a logical execution failure — it converts any
			// such failure (and any infrastructure failure) into the returned
			// error instead, exactly like `erst debug`/`erst compare` already
			// treat it (see internal/cmd/debug.go's `errors.WrapSimulationFailed
			// (err, "")` on any non-nil err from Run). So "did replay predict
			// success" is "did Run return a nil error", not a resp.Status check.
			resp, err := protocolRunner.Run(ctx, req)
			gotSuccessful := err == nil

			if reason, known := knownLimitations[fixture.TxHash]; known {
				if gotSuccessful == fixture.Expected.Successful {
					t.Fatalf("fixture %s is listed in knownLimitations as a divergence "+
						"(%s), but replay now matches the recorded outcome (both %v) — "+
						"the underlying gap may be fixed; remove this fixture's entry from "+
						"knownLimitations so it's asserted on normally",
						fixture.TxHash, reason, gotSuccessful)
				}
				t.Skipf("known limitation, not asserted: %s", reason)
				return
			}

			if gotSuccessful != fixture.Expected.Successful {
				var status string
				if resp != nil {
					status = resp.Status
				}
				t.Fatalf("replay of %s: local result was successful=%v (status=%q, err=%v), "+
					"but the network recorded successful=%v",
					fixture.TxHash, gotSuccessful, status, err, fixture.Expected.Successful)
			}
		})
	}
}
