// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package simulator

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"testing"
	"time"

	ierrors "github.com/dotandev/hintents/internal/errors"
	"github.com/dotandev/hintents/internal/rpc"
	"github.com/stellar/go-stellar-sdk/xdr"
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

// knownFieldLimitations tracks per-field divergences on a golden fixture whose
// overall outcome and remaining fields still match the chain.
var knownFieldLimitations = map[string]map[string]string{
	"255181d413307b6e466f5b146f8d37d503f3b08207ccf2b0afe86f6a335d16c9": {
		"contract_events": "ROADMAP.md §1.3 (no archival ledger-state source): set_scores derives emitted score_change events from 39 ReadOnly oracle entries captured at ledger 5536376 (after tx execution at 5536050) because unmodified ReadOnly pre-state is absent from result_meta_xdr; return_value and all 13 RW ledger_changes still match.",
	},
}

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

	runner, err := NewRunnerInterface()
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

			req := &SimulationRequest{
				EnvelopeXdr:       fixture.EnvelopeXdr,
				ResultMetaXdr:     fixture.ResultMetaXdr,
				LedgerEntries:     fixture.LedgerEntries,
				Timestamp:         fixture.LedgerCloseTime,
				LedgerSequence:    fixture.LedgerSequence,
				NetworkPassphrase: goldenNetworkPassphrase(fixture.Network),
				// ProtocolVersion deliberately left nil — see the comment on
				// goldenFixtureTargets in golden_capture_test.go for why the
				// fixture's captured protocol isn't fed through: the host runs
				// only its own ledger protocol (HostProtocolVersion).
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
			resp, err := runner.Run(ctx, req)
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

			fieldDiffs := compareGoldenFields(fixture.Expected, resp, err)
			fieldLimits := knownFieldLimitations[fixture.TxHash]
			for field, reason := range fieldLimits {
				if len(fieldDiffs.byField[field]) == 0 {
					t.Errorf("fixture %s has %s listed in knownFieldLimitations (%s), "+
						"but replay now matches — remove this entry so it's asserted normally",
						fixture.TxHash, field, reason)
				} else {
					t.Logf("known field limitation (%s): %s (currently: %s)",
						field, reason, strings.Join(fieldDiffs.byField[field], "; "))
				}
			}

			for _, field := range goldenFieldOrder {
				if _, skipKnown := fieldLimits[field]; skipKnown {
					continue
				}
				for _, diff := range fieldDiffs.byField[field] {
					t.Errorf("replay of %s: %s", fixture.TxHash, diff)
				}
			}
		})
	}
}

var goldenFieldOrder = []string{
	"successful",
	"return_value",
	"contract_events",
	"ledger_changes",
	"error",
}

type goldenDiffReport struct {
	byField map[string][]string
}

func (r *goldenDiffReport) add(field, msg string) {
	r.byField[field] = append(r.byField[field], msg)
}

func compareGoldenFields(expected GoldenExpected, resp *SimulationResponse, runErr error) goldenDiffReport {
	report := goldenDiffReport{
		byField: make(map[string][]string),
	}

	gotSuccessful := runErr == nil
	if gotSuccessful != expected.Successful {
		var status string
		if resp != nil {
			status = resp.Status
		}
		report.add("successful", fmt.Sprintf(
			"successful=%v (status=%q, err=%v), want successful=%v",
			gotSuccessful, status, runErr, expected.Successful,
		))
	}

	if expected.ReturnValue != "" {
		if resp == nil {
			report.add("return_value", fmt.Sprintf(
				"no simulation response (err=%v), want return_value=%q",
				runErr, expected.ReturnValue,
			))
		} else if resp.ReturnValue != expected.ReturnValue {
			report.add("return_value", fmt.Sprintf(
				"return_value=%q, want %q",
				resp.ReturnValue, expected.ReturnValue,
			))
		}
	}

	if expected.ContractEvents != nil {
		wantEvents := *expected.ContractEvents
		if resp == nil {
			report.add("contract_events", fmt.Sprintf(
				"no simulation response (err=%v), want %d contract events",
				runErr, len(wantEvents),
			))
		} else {
			compareContractEvents(&report, wantEvents, resp.ContractEvents)
		}
	}

	if expected.LedgerChanges != nil {
		wantChanges := *expected.LedgerChanges
		if resp == nil {
			report.add("ledger_changes", fmt.Sprintf(
				"no simulation response (err=%v), want %d RW ledger entries",
				runErr, len(wantChanges),
			))
		} else {
			compareLedgerChanges(&report, wantChanges, resp.LedgerChanges)
		}
	}

	if expected.Error != "" {
		gotErr := extractReplayHostError(resp, runErr)
		if gotErr != expected.Error {
			report.add("error", fmt.Sprintf(
				"host error=%q (raw err=%v), want %q",
				gotErr, runErr, expected.Error,
			))
		}
	}

	return report
}

func compareContractEvents(report *goldenDiffReport, want, got []string) {
	if len(got) != len(want) {
		report.add("contract_events", fmt.Sprintf(
			"event count=%d, want %d",
			len(got), len(want),
		))
	}
	shared := len(want)
	if len(got) < shared {
		shared = len(got)
	}
	for i := 0; i < shared; i++ {
		if got[i] != want[i] {
			report.add("contract_events", fmt.Sprintf(
				"contract_events[%d]=%q, want %q",
				i, got[i], want[i],
			))
		}
	}
	for i := shared; i < len(got); i++ {
		report.add("contract_events", fmt.Sprintf(
			"unexpected extra contract_events[%d]=%q",
			i, got[i],
		))
	}
	for i := shared; i < len(want); i++ {
		report.add("contract_events", fmt.Sprintf(
			"missing contract_events[%d]=%q",
			i, want[i],
		))
	}
}

func compareLedgerChanges(report *goldenDiffReport, want, got map[string]*string) {
	if got == nil && len(want) > 0 {
		report.add("ledger_changes", fmt.Sprintf(
			"ledger_changes is nil, want %d RW footprint entries",
			len(want),
		))
		return
	}

	wantKeys := make([]string, 0, len(want))
	for k := range want {
		wantKeys = append(wantKeys, k)
	}
	sort.Strings(wantKeys)

	for _, k := range wantKeys {
		wantVal := want[k]
		gotVal, exists := got[k]
		if !exists {
			report.add("ledger_changes", fmt.Sprintf(
				"missing RW key %s (want %s)",
				k, formatLedgerEntryPtr(wantVal),
			))
			continue
		}
		equal, err := ledgerEntryStatesEqual(wantVal, gotVal)
		if err != nil {
			report.add("ledger_changes", fmt.Sprintf(
				"RW key %s comparison error: %v",
				k, err,
			))
			continue
		}
		if !equal {
			report.add("ledger_changes", fmt.Sprintf(
				"RW key %s mismatch: got %s, want %s",
				k, formatLedgerEntryPtr(gotVal), formatLedgerEntryPtr(wantVal),
			))
		}
	}

	var extraKeys []string
	for k := range got {
		if _, expectedKey := want[k]; !expectedKey {
			extraKeys = append(extraKeys, k)
		}
	}
	sort.Strings(extraKeys)
	for _, k := range extraKeys {
		report.add("ledger_changes", fmt.Sprintf(
			"unexpected extra RW key %s (%s)",
			k, formatLedgerEntryPtr(got[k]),
		))
	}
}

func formatLedgerEntryPtr(val *string) string {
	if val == nil {
		return "<deleted>"
	}
	return *val
}

// ledgerEntryStatesEqual compares two post-state LedgerEntry XDR strings (or
// nil for deleted entries). soroban-env-host leaves LastModifiedLedgerSeq at 0
// because stellar-core sets it when committing the ledger, so that metadata
// field is normalized when the raw base64 strings differ.
func ledgerEntryStatesEqual(want, got *string) (bool, error) {
	if want == nil && got == nil {
		return true, nil
	}
	if want == nil || got == nil {
		return false, nil
	}
	if *want == *got {
		return true, nil
	}

	wantBytes, err := normalizeLedgerEntryForCompare(*want)
	if err != nil {
		return false, fmt.Errorf("want entry: %w", err)
	}
	gotBytes, err := normalizeLedgerEntryForCompare(*got)
	if err != nil {
		return false, fmt.Errorf("got entry: %w", err)
	}
	return bytes.Equal(wantBytes, gotBytes), nil
}

func normalizeLedgerEntryForCompare(b64 string) ([]byte, error) {
	raw, err := base64.StdEncoding.DecodeString(b64)
	if err != nil {
		return nil, err
	}
	var entry xdr.LedgerEntry
	if err := entry.UnmarshalBinary(raw); err != nil {
		return nil, err
	}
	entry.LastModifiedLedgerSeq = 0
	return entry.MarshalBinary()
}

var hostErrorDebugPattern = regexp.MustCompile(`Error\(([A-Za-z0-9_]+,\s*(?:#\d+|[A-Za-z0-9_]+))\)`)

func extractReplayHostError(resp *SimulationResponse, runErr error) string {
	if resp != nil {
		if resp.HostError != "" {
			return resp.HostError
		}
		if resp.Error != "" {
			if code := extractHostErrorFromString(resp.Error); code != "" {
				return code
			}
		}
	}
	if runErr != nil {
		return extractHostErrorFromString(runErr.Error())
	}
	return ""
}

func extractHostErrorFromString(raw string) string {
	for idx := 0; idx < len(raw); idx++ {
		if raw[idx] != '{' {
			continue
		}
		var structured StructuredError
		dec := json.NewDecoder(strings.NewReader(raw[idx:]))
		if err := dec.Decode(&structured); err == nil {
			if structured.HostError != "" {
				return structured.HostError
			}
			if structured.Message != "" {
				if match := hostErrorDebugPattern.FindStringSubmatch(structured.Message); len(match) == 2 {
					return match[1]
				}
			}
		}
	}
	if match := hostErrorDebugPattern.FindStringSubmatch(raw); len(match) == 2 {
		return match[1]
	}
	return ""
}
