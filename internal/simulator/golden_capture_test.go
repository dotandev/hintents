// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package simulator

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/dotandev/hintents/internal/rpc"
	"github.com/stellar/go-stellar-sdk/xdr"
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

// GoldenExpected is the ground truth a replay is judged against, extracted from
// the fixture's result_meta_xdr and envelope footprint.
type GoldenExpected struct {
	Successful     bool                `json:"successful"`
	ReturnValue    string              `json:"return_value,omitempty"`
	ContractEvents *[]string           `json:"contract_events,omitempty"`
	LedgerChanges  *map[string]*string `json:"ledger_changes,omitempty"`
	Error          string              `json:"error,omitempty"`
}

type goldenFixtureTarget struct {
	network rpc.Network
	txHash  string
}

// goldenFixtureTargets are real, current testnet transactions, not
// historical ones, and not mainnet. Two things ruled those out, both
// documented in full in docs/REPLAY_FIDELITY.md:
//
//   - An earlier attempt pinned transactions from testnet's protocol-27 era
//     specifically (matching the pinned soroban-env-host build), found by
//     binary-searching Horizon for the 27→28 ledger boundary. Every one
//     failed ResolveReplayState with "EOF while decoding 4 bytes": Soroban
//     RPC's getTransaction only retains result-meta XDR for a short rolling
//     window, far shorter than Horizon's transaction history. By the time a
//     network's protocol has moved past 27 (both already have, to 29), the
//     XDR data needed to replay a transaction from that now-past era has
//     typically already expired from RPC — it isn't just stale, it's gone.
//     This is a sharper version of the "no archival ledger-state source" gap
//     in ROADMAP.md §1.3.
//   - Mainnet: Horizon no longer serves result_meta_xdr for mainnet
//     transactions at all (confirmed directly — present and populated on
//     testnet, empty on mainnet for an equally recent transaction), and the
//     client's fallback to Soroban RPC's getTransaction via the public demo
//     endpoint didn't succeed either. Scoped out for this pass rather than
//     chasing a reliable mainnet RPC endpoint; see docs/REPLAY_FIDELITY.md.
//
// So: current testnet transactions, fully fetchable today. Their captured
// ProtocolVersion is real (29 at capture time) but TestGoldenReplay does not
// pass it to the simulator — the host is pinned to 27 and rejects a declared
// protocol newer than itself with exactly the "contract protocol number is
// newer than host" error ROADMAP §1.1 opens with. golden_replay_test.go
// leaves ProtocolVersion unset, matching what `erst debug` does today
// without an explicit --protocol-version override.
var goldenFixtureTargets = []goldenFixtureTarget{
	// Clean success: on-chain succeeded, replay succeeds. (Pre-upgrade
	// ReadOnly snapshot in testdata/golden/ is retained because live RPC now
	// serves an upgraded contract instance not in this tx's footprint.)
	{network: rpc.Testnet, txHash: "255181d413307b6e466f5b146f8d37d503f3b08207ccf2b0afe86f6a335d16c9"},
	// Clean failure: on-chain trapped with Storage, ExceededLimit.
	{network: rpc.Testnet, txHash: "f605fb6ad8d2d34f8ea0f6ad1832d2b1047ef17fad4ad1ea74f6b9d97f6eab11"},
	// Clean success: on-chain set_prices succeeded with 0 events and 3 RW updates.
	{network: rpc.Testnet, txHash: "4802624d9c980ab188a0a837419a22c2900febe094556e8cedf5e77363c97606"},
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

	for _, target := range goldenFixtureTargets {
		target := target
		t.Run(fmt.Sprintf("%s_%s", target.network, target.txHash[:12]), func(t *testing.T) {
			client, err := rpc.NewClient(rpc.WithNetwork(target.network))
			if err != nil {
				t.Fatalf("failed to build RPC client: %v", err)
			}

			ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
			defer cancel()

			resp, err := client.GetTransaction(ctx, target.txHash)
			if err != nil {
				t.Fatalf("GetTransaction(%s): %v", target.txHash, err)
			}

			ledgerEntries, err := client.ResolveReplayState(ctx, resp.EnvelopeXdr, resp.ResultMetaXdr)
			if err != nil {
				t.Fatalf("ResolveReplayState(%s): %v", target.txHash, err)
			}

			header, err := client.GetLedgerHeader(ctx, resp.LedgerSequence)
			if err != nil {
				t.Fatalf("GetLedgerHeader(%d): %v", resp.LedgerSequence, err)
			}

			expected, err := extractGoldenExpected(resp.EnvelopeXdr, resp.ResultMetaXdr, ledgerEntries, resp.Successful)
			if err != nil {
				t.Fatalf("extractGoldenExpected(%s): %v", target.txHash, err)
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
				Expected:        expected,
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

func extractGoldenExpected(envelopeXDR, resultMetaXDR string, preState map[string]string, successful bool) (GoldenExpected, error) {
	envBytes, err := base64.StdEncoding.DecodeString(envelopeXDR)
	if err != nil {
		return GoldenExpected{}, fmt.Errorf("decode envelope_xdr: %w", err)
	}
	var env xdr.TransactionEnvelope
	if err := env.UnmarshalBinary(envBytes); err != nil {
		return GoldenExpected{}, fmt.Errorf("unmarshal envelope_xdr: %w", err)
	}

	sorobanData, err := extractSorobanData(&env)
	if err != nil {
		return GoldenExpected{}, err
	}

	metaBytes, err := base64.StdEncoding.DecodeString(resultMetaXDR)
	if err != nil {
		return GoldenExpected{}, fmt.Errorf("decode result_meta_xdr: %w", err)
	}
	var meta xdr.TransactionMeta
	if err := meta.UnmarshalBinary(metaBytes); err != nil {
		return GoldenExpected{}, fmt.Errorf("unmarshal result_meta_xdr: %w", err)
	}

	if successful {
		return extractSuccessExpected(&meta, sorobanData.Resources.Footprint.ReadWrite, preState)
	}
	return extractFailureExpected(&meta)
}

func extractSorobanData(env *xdr.TransactionEnvelope) (*xdr.SorobanTransactionData, error) {
	switch env.Type {
	case xdr.EnvelopeTypeEnvelopeTypeTx:
		if env.V1 != nil && env.V1.Tx.Ext.SorobanData != nil {
			return env.V1.Tx.Ext.SorobanData, nil
		}
	case xdr.EnvelopeTypeEnvelopeTypeTxFeeBump:
		if env.FeeBump != nil && env.FeeBump.Tx.InnerTx.V1 != nil && env.FeeBump.Tx.InnerTx.V1.Tx.Ext.SorobanData != nil {
			return env.FeeBump.Tx.InnerTx.V1.Tx.Ext.SorobanData, nil
		}
	}
	return nil, fmt.Errorf("envelope has no SorobanTransactionData")
}

func extractSuccessExpected(meta *xdr.TransactionMeta, rwFootprint []xdr.LedgerKey, preState map[string]string) (GoldenExpected, error) {
	var returnVal *xdr.ScVal
	var rawEvents []xdr.ContractEvent
	var opChanges [][]xdr.LedgerEntryChange

	switch meta.V {
	case 4:
		if meta.V4 == nil || meta.V4.SorobanMeta == nil || meta.V4.SorobanMeta.ReturnValue == nil {
			return GoldenExpected{}, fmt.Errorf("TransactionMeta V4 missing SorobanMeta.ReturnValue")
		}
		if len(meta.V4.Operations) == 0 {
			return GoldenExpected{}, fmt.Errorf("TransactionMeta V4 missing Operations for successful tx")
		}
		returnVal = meta.V4.SorobanMeta.ReturnValue
		for _, op := range meta.V4.Operations {
			rawEvents = append(rawEvents, op.Events...)
			opChanges = append(opChanges, op.Changes)
		}
	case 3:
		if meta.V3 == nil || meta.V3.SorobanMeta == nil {
			return GoldenExpected{}, fmt.Errorf("TransactionMeta V3 missing SorobanMeta")
		}
		rv := meta.V3.SorobanMeta.ReturnValue
		returnVal = &rv
		rawEvents = append(rawEvents, meta.V3.SorobanMeta.Events...)
		for _, op := range meta.V3.Operations {
			opChanges = append(opChanges, op.Changes)
		}
	default:
		return GoldenExpected{}, fmt.Errorf("unsupported TransactionMeta version %d", meta.V)
	}

	rvBytes, err := returnVal.MarshalBinary()
	if err != nil {
		return GoldenExpected{}, fmt.Errorf("marshal return_value: %w", err)
	}
	returnValueB64 := base64.StdEncoding.EncodeToString(rvBytes)

	contractEvents := make([]string, 0, len(rawEvents))
	for i, ev := range rawEvents {
		evBytes, err := ev.MarshalBinary()
		if err != nil {
			return GoldenExpected{}, fmt.Errorf("marshal contract_events[%d]: %w", i, err)
		}
		contractEvents = append(contractEvents, base64.StdEncoding.EncodeToString(evBytes))
	}

	postByOp := make(map[string]*string)
	for _, changes := range opChanges {
		for _, ch := range changes {
			switch ch.Type {
			case xdr.LedgerEntryChangeTypeLedgerEntryCreated:
				if ch.Created == nil {
					return GoldenExpected{}, fmt.Errorf("created change missing entry")
				}
				if err := recordPostEntry(postByOp, ch.Created); err != nil {
					return GoldenExpected{}, err
				}
			case xdr.LedgerEntryChangeTypeLedgerEntryUpdated:
				if ch.Updated == nil {
					return GoldenExpected{}, fmt.Errorf("updated change missing entry")
				}
				if err := recordPostEntry(postByOp, ch.Updated); err != nil {
					return GoldenExpected{}, err
				}
			case xdr.LedgerEntryChangeTypeLedgerEntryRestored:
				if ch.Restored == nil {
					return GoldenExpected{}, fmt.Errorf("restored change missing entry")
				}
				if err := recordPostEntry(postByOp, ch.Restored); err != nil {
					return GoldenExpected{}, err
				}
			case xdr.LedgerEntryChangeTypeLedgerEntryRemoved:
				if ch.Removed == nil {
					return GoldenExpected{}, fmt.Errorf("removed change missing key")
				}
				kb, err := ch.Removed.MarshalBinary()
				if err != nil {
					return GoldenExpected{}, fmt.Errorf("marshal removed key: %w", err)
				}
				postByOp[base64.StdEncoding.EncodeToString(kb)] = nil
			case xdr.LedgerEntryChangeTypeLedgerEntryState:
				// Pre-state marker only.
			default:
				return GoldenExpected{}, fmt.Errorf("unsupported ledger entry change type %s", ch.Type)
			}
		}
	}

	ledgerChanges := make(map[string]*string, len(rwFootprint))
	for i, rwKey := range rwFootprint {
		kb, err := rwKey.MarshalBinary()
		if err != nil {
			return GoldenExpected{}, fmt.Errorf("marshal rw footprint key[%d]: %w", i, err)
		}
		keyB64 := base64.StdEncoding.EncodeToString(kb)
		if postVal, ok := postByOp[keyB64]; ok {
			ledgerChanges[keyB64] = postVal
			continue
		}
		if preVal, ok := preState[keyB64]; ok && preVal != "" {
			copied := preVal
			ledgerChanges[keyB64] = &copied
			continue
		}
		ledgerChanges[keyB64] = nil
	}

	return GoldenExpected{
		Successful:     true,
		ReturnValue:    returnValueB64,
		ContractEvents: &contractEvents,
		LedgerChanges:  &ledgerChanges,
	}, nil
}

func recordPostEntry(dst map[string]*string, entry *xdr.LedgerEntry) error {
	lk, err := entry.LedgerKey()
	if err != nil {
		return fmt.Errorf("derive ledger key from entry: %w", err)
	}
	kb, err := lk.MarshalBinary()
	if err != nil {
		return fmt.Errorf("marshal ledger key: %w", err)
	}
	eb, err := entry.MarshalBinary()
	if err != nil {
		return fmt.Errorf("marshal ledger entry: %w", err)
	}
	val := base64.StdEncoding.EncodeToString(eb)
	dst[base64.StdEncoding.EncodeToString(kb)] = &val
	return nil
}

func extractFailureExpected(meta *xdr.TransactionMeta) (GoldenExpected, error) {
	var diagEvents []xdr.DiagnosticEvent
	switch meta.V {
	case 4:
		if meta.V4 == nil {
			return GoldenExpected{}, fmt.Errorf("TransactionMeta V4 is nil")
		}
		diagEvents = meta.V4.DiagnosticEvents
	case 3:
		if meta.V3 == nil || meta.V3.SorobanMeta == nil {
			return GoldenExpected{}, fmt.Errorf("TransactionMeta V3 missing SorobanMeta")
		}
		diagEvents = meta.V3.SorobanMeta.DiagnosticEvents
	default:
		return GoldenExpected{}, fmt.Errorf("unsupported TransactionMeta version %d", meta.V)
	}

	// Scan from newest to oldest so nested caught errors don't shadow the
	// top-level host error that terminated the transaction.
	for _, topicName := range []string{"error", "host_fn_failed"} {
		for i := len(diagEvents) - 1; i >= 0; i-- {
			de := diagEvents[i]
			if de.Event.Type != xdr.ContractEventTypeDiagnostic || de.Event.Body.V0 == nil {
				continue
			}
			v0 := de.Event.Body.V0
			if len(v0.Topics) < 2 || v0.Topics[0].Type != xdr.ScValTypeScvSymbol || v0.Topics[0].Sym == nil {
				continue
			}
			if string(*v0.Topics[0].Sym) != topicName {
				continue
			}
			if v0.Topics[1].Type != xdr.ScValTypeScvError || v0.Topics[1].Error == nil {
				continue
			}
			formatted, err := formatScError(*v0.Topics[1].Error)
			if err != nil {
				return GoldenExpected{}, err
			}
			return GoldenExpected{
				Successful: false,
				Error:      formatted,
			}, nil
		}
	}

	return GoldenExpected{}, fmt.Errorf("no host ScError found in %d diagnostic events", len(diagEvents))
}

func formatScError(scErr xdr.ScError) (string, error) {
	if scErr.Type == xdr.ScErrorTypeSceContract {
		if scErr.ContractCode == nil {
			return "", fmt.Errorf("contract ScError missing contractCode")
		}
		return fmt.Sprintf("Contract, #%d", *scErr.ContractCode), nil
	}

	typeName, ok := scErrorTypeNames[scErr.Type]
	if !ok {
		return "", fmt.Errorf("unknown ScErrorType %d", scErr.Type)
	}
	if scErr.Code == nil {
		return "", fmt.Errorf("ScError %s missing code", typeName)
	}
	codeName, ok := scErrorCodeNames[*scErr.Code]
	if !ok {
		return "", fmt.Errorf("unknown ScErrorCode %d", *scErr.Code)
	}
	return fmt.Sprintf("%s, %s", typeName, codeName), nil
}

var scErrorTypeNames = map[xdr.ScErrorType]string{
	xdr.ScErrorTypeSceContract: "Contract",
	xdr.ScErrorTypeSceWasmVm:   "WasmVm",
	xdr.ScErrorTypeSceContext:  "Context",
	xdr.ScErrorTypeSceStorage:  "Storage",
	xdr.ScErrorTypeSceObject:   "Object",
	xdr.ScErrorTypeSceCrypto:   "Crypto",
	xdr.ScErrorTypeSceEvents:   "Events",
	xdr.ScErrorTypeSceBudget:   "Budget",
	xdr.ScErrorTypeSceValue:    "Value",
	xdr.ScErrorTypeSceAuth:     "Auth",
}

var scErrorCodeNames = map[xdr.ScErrorCode]string{
	xdr.ScErrorCodeScecArithDomain:    "ArithDomain",
	xdr.ScErrorCodeScecIndexBounds:    "IndexBounds",
	xdr.ScErrorCodeScecInvalidInput:   "InvalidInput",
	xdr.ScErrorCodeScecMissingValue:   "MissingValue",
	xdr.ScErrorCodeScecExistingValue:  "ExistingValue",
	xdr.ScErrorCodeScecExceededLimit:  "ExceededLimit",
	xdr.ScErrorCodeScecInvalidAction:  "InvalidAction",
	xdr.ScErrorCodeScecInternalError:  "InternalError",
	xdr.ScErrorCodeScecUnexpectedType: "UnexpectedType",
	xdr.ScErrorCodeScecUnexpectedSize: "UnexpectedSize",
}
