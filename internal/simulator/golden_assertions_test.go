// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package simulator

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	ierrors "github.com/dotandev/hintents/internal/errors"
	"github.com/dotandev/hintents/internal/ipc"
	"github.com/stellar/go-stellar-sdk/xdr"
)

func testLedgerKeyAndEntry(t *testing.T, id byte, val uint32, lastMod uint32) (xdr.LedgerKey, xdr.LedgerEntry, string, string) {
	t.Helper()
	cid := xdr.ContractId{id}
	addr := xdr.ScAddress{
		Type:       xdr.ScAddressTypeScAddressTypeContract,
		ContractId: &cid,
	}
	scKey := xdr.ScVal{Type: xdr.ScValTypeScvU32, U32: ptrUint32(uint32(id))}
	scVal := xdr.ScVal{Type: xdr.ScValTypeScvU32, U32: ptrUint32(val)}

	key := xdr.LedgerKey{
		Type: xdr.LedgerEntryTypeContractData,
		ContractData: &xdr.LedgerKeyContractData{
			Contract:   addr,
			Key:        scKey,
			Durability: xdr.ContractDataDurabilityPersistent,
		},
	}
	entry := xdr.LedgerEntry{
		LastModifiedLedgerSeq: xdr.Uint32(lastMod),
		Data: xdr.LedgerEntryData{
			Type: xdr.LedgerEntryTypeContractData,
			ContractData: &xdr.ContractDataEntry{
				Ext:        xdr.ExtensionPoint{V: 0},
				Contract:   addr,
				Key:        scKey,
				Durability: xdr.ContractDataDurabilityPersistent,
				Val:        scVal,
			},
		},
		Ext: xdr.LedgerEntryExt{V: 0},
	}
	kb, err := key.MarshalBinary()
	if err != nil {
		t.Fatalf("marshal key: %v", err)
	}
	eb, err := entry.MarshalBinary()
	if err != nil {
		t.Fatalf("marshal entry: %v", err)
	}
	return key, entry, base64.StdEncoding.EncodeToString(kb), base64.StdEncoding.EncodeToString(eb)
}

func testSorobanEnvelope(t *testing.T, readOnly, readWrite []xdr.LedgerKey) string {
	t.Helper()
	var accountID xdr.Uint256
	accountID[0] = 1
	env := xdr.TransactionEnvelope{
		Type: xdr.EnvelopeTypeEnvelopeTypeTx,
		V1: &xdr.TransactionV1Envelope{
			Tx: xdr.Transaction{
				SourceAccount: xdr.MuxedAccount{
					Type:    xdr.CryptoKeyTypeKeyTypeEd25519,
					Ed25519: &accountID,
				},
				Fee:    100,
				SeqNum: 1,
				Cond:   xdr.Preconditions{Type: xdr.PreconditionTypePrecondNone},
				Memo:   xdr.Memo{Type: xdr.MemoTypeMemoNone},
				Ext: xdr.TransactionExt{
					V: 1,
					SorobanData: &xdr.SorobanTransactionData{
						Resources: xdr.SorobanResources{
							Footprint: xdr.LedgerFootprint{
								ReadOnly:  readOnly,
								ReadWrite: readWrite,
							},
						},
					},
				},
			},
		},
	}
	raw, err := env.MarshalBinary()
	if err != nil {
		t.Fatalf("marshal envelope: %v", err)
	}
	return base64.StdEncoding.EncodeToString(raw)
}

func testContractEventB64(t *testing.T, sym string, dataVal uint32) (xdr.ContractEvent, string) {
	t.Helper()
	s := xdr.ScSymbol(sym)
	cid := xdr.ContractId{0xaa}
	ev := xdr.ContractEvent{
		Ext:        xdr.ExtensionPoint{V: 0},
		ContractId: &cid,
		Type:       xdr.ContractEventTypeContract,
		Body: xdr.ContractEventBody{
			V: 0,
			V0: &xdr.ContractEventV0{
				Topics: []xdr.ScVal{{Type: xdr.ScValTypeScvSymbol, Sym: &s}},
				Data:   xdr.ScVal{Type: xdr.ScValTypeScvU32, U32: ptrUint32(dataVal)},
			},
		},
	}
	raw, err := ev.MarshalBinary()
	if err != nil {
		t.Fatalf("marshal event: %v", err)
	}
	return ev, base64.StdEncoding.EncodeToString(raw)
}

func testDiagnosticErrEvent(topicName string, scErr xdr.ScError) xdr.DiagnosticEvent {
	sym := xdr.ScSymbol(topicName)
	return xdr.DiagnosticEvent{
		InSuccessfulContractCall: false,
		Event: xdr.ContractEvent{
			Ext:  xdr.ExtensionPoint{V: 0},
			Type: xdr.ContractEventTypeDiagnostic,
			Body: xdr.ContractEventBody{
				V: 0,
				V0: &xdr.ContractEventV0{
					Topics: []xdr.ScVal{
						{Type: xdr.ScValTypeScvSymbol, Sym: &sym},
						{Type: xdr.ScValTypeScvError, Error: &scErr},
					},
					Data: xdr.ScVal{Type: xdr.ScValTypeScvVoid},
				},
			},
		},
	}
}

func encodeMetaB64(t *testing.T, meta xdr.TransactionMeta) string {
	t.Helper()
	raw, err := meta.MarshalBinary()
	if err != nil {
		t.Fatalf("marshal meta: %v", err)
	}
	return base64.StdEncoding.EncodeToString(raw)
}

func ptrUint32(v uint32) *xdr.Uint32 {
	u := xdr.Uint32(v)
	return &u
}
func ptrString(s string) *string { return &s }

func TestExtractGoldenExpectedV4Success(t *testing.T) {
	kCreated, eCreated, kCreatedB64, eCreatedB64 := testLedgerKeyAndEntry(t, 1, 11, 500)
	kUpdated, eUpdatedPre, kUpdatedB64, eUpdatedPreB64 := testLedgerKeyAndEntry(t, 2, 20, 400)
	_, eUpdatedPost, _, eUpdatedPostB64 := testLedgerKeyAndEntry(t, 2, 22, 500)
	kDeleted, eDeletedPre, kDeletedB64, eDeletedPreB64 := testLedgerKeyAndEntry(t, 3, 30, 400)
	kUntouched, _, kUntouchedB64, eUntouchedB64 := testLedgerKeyAndEntry(t, 4, 40, 400)
	kRO, eROPost, _, _ := testLedgerKeyAndEntry(t, 5, 55, 500)

	ttlKey := xdr.LedgerKey{Type: xdr.LedgerEntryTypeTtl, Ttl: &xdr.LedgerKeyTtl{KeyHash: xdr.Hash{9}}}
	_ = ttlKey
	ev1, ev1B64 := testContractEventB64(t, "first", 1)
	ev2, ev2B64 := testContractEventB64(t, "second", 2)

	rv := xdr.ScVal{Type: xdr.ScValTypeScvU32, U32: ptrUint32(42)}
	rvBytes, _ := rv.MarshalBinary()
	rvB64 := base64.StdEncoding.EncodeToString(rvBytes)

	envB64 := testSorobanEnvelope(t, []xdr.LedgerKey{kRO}, []xdr.LedgerKey{kCreated, kUpdated, kDeleted, kUntouched})
	metaB64 := encodeMetaB64(t, xdr.TransactionMeta{
		V: 4,
		V4: &xdr.TransactionMetaV4{
			SorobanMeta: &xdr.SorobanTransactionMetaV2{ReturnValue: &rv},
			Operations: []xdr.OperationMetaV2{
				{
					Events: []xdr.ContractEvent{ev1, ev2},
					Changes: xdr.LedgerEntryChanges{
						{Type: xdr.LedgerEntryChangeTypeLedgerEntryCreated, Created: &eCreated},
						{Type: xdr.LedgerEntryChangeTypeLedgerEntryState, State: &eUpdatedPre},
						{Type: xdr.LedgerEntryChangeTypeLedgerEntryUpdated, Updated: &eUpdatedPost},
						{Type: xdr.LedgerEntryChangeTypeLedgerEntryState, State: &eDeletedPre},
						{Type: xdr.LedgerEntryChangeTypeLedgerEntryRemoved, Removed: &kDeleted},
						// Non-RW entry change must be ignored by ledger_changes.
						{Type: xdr.LedgerEntryChangeTypeLedgerEntryUpdated, Updated: &eROPost},
					},
				},
			},
		},
	})

	preState := map[string]string{
		kUpdatedB64:   eUpdatedPreB64,
		kDeletedB64:   eDeletedPreB64,
		kUntouchedB64: eUntouchedB64,
	}

	got, err := extractGoldenExpected(envB64, metaB64, preState, true)
	if err != nil {
		t.Fatalf("extractGoldenExpected unexpected error: %v", err)
	}

	if !got.Successful || got.ReturnValue != rvB64 {
		t.Fatalf("got successful=%v return_value=%q, want true / %q", got.Successful, got.ReturnValue, rvB64)
	}
	if got.ContractEvents == nil || len(*got.ContractEvents) != 2 || (*got.ContractEvents)[0] != ev1B64 || (*got.ContractEvents)[1] != ev2B64 {
		t.Fatalf("got contract_events=%v, want [%s, %s]", got.ContractEvents, ev1B64, ev2B64)
	}
	if got.LedgerChanges == nil || len(*got.LedgerChanges) != 4 {
		t.Fatalf("got ledger_changes=%v, want 4 RW keys", got.LedgerChanges)
	}
	lc := *got.LedgerChanges
	if lc[kCreatedB64] == nil || *lc[kCreatedB64] != eCreatedB64 {
		t.Errorf("created key mismatch: got %v, want %s", lc[kCreatedB64], eCreatedB64)
	}
	if lc[kUpdatedB64] == nil || *lc[kUpdatedB64] != eUpdatedPostB64 {
		t.Errorf("updated key mismatch: got %v, want %s", lc[kUpdatedB64], eUpdatedPostB64)
	}
	if v, ok := lc[kDeletedB64]; !ok || v != nil {
		t.Errorf("deleted key mismatch: present=%v val=%v, want present=true nil", ok, v)
	}
	if lc[kUntouchedB64] == nil || *lc[kUntouchedB64] != eUntouchedB64 {
		t.Errorf("untouched RW key mismatch: got %v, want %s", lc[kUntouchedB64], eUntouchedB64)
	}
}

func TestExtractGoldenExpectedV3AndErrors(t *testing.T) {
	kRW, eRW, kRWB64, eRWB64 := testLedgerKeyAndEntry(t, 1, 7, 300)
	ev, evB64 := testContractEventB64(t, "v3_ev", 9)
	rv := xdr.ScVal{Type: xdr.ScValTypeScvVoid}
	rvBytes, _ := rv.MarshalBinary()

	envB64 := testSorobanEnvelope(t, nil, []xdr.LedgerKey{kRW})
	v3Meta := encodeMetaB64(t, xdr.TransactionMeta{
		V: 3,
		V3: &xdr.TransactionMetaV3{
			SorobanMeta: &xdr.SorobanTransactionMeta{
				ReturnValue: rv,
				Events:      []xdr.ContractEvent{ev},
			},
			Operations: []xdr.OperationMeta{
				{Changes: xdr.LedgerEntryChanges{{Type: xdr.LedgerEntryChangeTypeLedgerEntryUpdated, Updated: &eRW}}},
			},
		},
	})
	gotV3, err := extractGoldenExpected(envB64, v3Meta, nil, true)
	if err != nil {
		t.Fatalf("V3 extract failed: %v", err)
	}
	if gotV3.ReturnValue != base64.StdEncoding.EncodeToString(rvBytes) ||
		gotV3.ContractEvents == nil || len(*gotV3.ContractEvents) != 1 || (*gotV3.ContractEvents)[0] != evB64 ||
		gotV3.LedgerChanges == nil || *(*gotV3.LedgerChanges)[kRWB64] != eRWB64 {
		t.Fatalf("unexpected V3 expected: %+v", gotV3)
	}

	budgetCode := xdr.ScErrorCodeScecExceededLimit
	contractNum := xdr.Uint32(9)
	failMeta := encodeMetaB64(t, xdr.TransactionMeta{
		V: 4,
		V4: &xdr.TransactionMetaV4{
			DiagnosticEvents: []xdr.DiagnosticEvent{
				// Inner caught error earlier in execution:
				testDiagnosticErrEvent("error", xdr.ScError{Type: xdr.ScErrorTypeSceBudget, Code: &budgetCode}),
				// Outer contract error terminating execution:
				testDiagnosticErrEvent("error", xdr.ScError{Type: xdr.ScErrorTypeSceContract, ContractCode: &contractNum}),
			},
		},
	})
	gotFail, err := extractGoldenExpected(envB64, failMeta, nil, false)
	if err != nil {
		t.Fatalf("failure extract failed: %v", err)
	}
	if gotFail.Successful || gotFail.Error != "Contract, #9" {
		t.Fatalf("got fail=%+v, want Error=\"Contract, #9\"", gotFail)
	}

	budgetMeta := encodeMetaB64(t, xdr.TransactionMeta{
		V: 3,
		V3: &xdr.TransactionMetaV3{
			SorobanMeta: &xdr.SorobanTransactionMeta{
				ReturnValue: xdr.ScVal{Type: xdr.ScValTypeScvVoid},
				DiagnosticEvents: []xdr.DiagnosticEvent{
					testDiagnosticErrEvent("host_fn_failed", xdr.ScError{Type: xdr.ScErrorTypeSceBudget, Code: &budgetCode}),
				},
			},
		},
	})
	gotBudget, err := extractGoldenExpected(envB64, budgetMeta, nil, false)
	if err != nil {
		t.Fatalf("budget fail extract failed: %v", err)
	}
	if gotBudget.Error != "Budget, ExceededLimit" {
		t.Fatalf("got Error=%q, want Budget, ExceededLimit", gotBudget.Error)
	}
}

func TestExtractGoldenExpectedRejectsIncompleteMeta(t *testing.T) {
	envB64 := testSorobanEnvelope(t, nil, nil)

	missingRV := encodeMetaB64(t, xdr.TransactionMeta{
		V:  4,
		V4: &xdr.TransactionMetaV4{Operations: []xdr.OperationMetaV2{{}}},
	})
	if _, err := extractGoldenExpected(envB64, missingRV, nil, true); err == nil {
		t.Fatal("expected error when SorobanMeta.ReturnValue is missing on success")
	}

	rv := xdr.ScVal{Type: xdr.ScValTypeScvVoid}
	missingOps := encodeMetaB64(t, xdr.TransactionMeta{
		V:  4,
		V4: &xdr.TransactionMetaV4{SorobanMeta: &xdr.SorobanTransactionMetaV2{ReturnValue: &rv}},
	})
	if _, err := extractGoldenExpected(envB64, missingOps, nil, true); err == nil {
		t.Fatal("expected error when Operations is empty on V4 success")
	}

	missingErr := encodeMetaB64(t, xdr.TransactionMeta{
		V:  4,
		V4: &xdr.TransactionMetaV4{},
	})
	if _, err := extractGoldenExpected(envB64, missingErr, nil, false); err == nil {
		t.Fatal("expected error when failure has no host ScError diagnostic event")
	}

	if _, err := extractGoldenExpected(testNonSorobanEnvelope(t), missingRV, nil, true); err == nil {
		t.Fatal("expected error when envelope lacks SorobanTransactionData")
	}
}

func testNonSorobanEnvelope(t *testing.T) string {
	t.Helper()
	var accountID xdr.Uint256
	env := xdr.TransactionEnvelope{
		Type: xdr.EnvelopeTypeEnvelopeTypeTx,
		V1: &xdr.TransactionV1Envelope{
			Tx: xdr.Transaction{
				SourceAccount: xdr.MuxedAccount{Type: xdr.CryptoKeyTypeKeyTypeEd25519, Ed25519: &accountID},
				Cond:          xdr.Preconditions{Type: xdr.PreconditionTypePrecondNone},
				Memo:          xdr.Memo{Type: xdr.MemoTypeMemoNone},
			},
		},
	}
	raw, _ := env.MarshalBinary()
	return base64.StdEncoding.EncodeToString(raw)
}

func TestCheckedInGoldenFixturesHaveCompleteExpectedFields(t *testing.T) {
	paths, err := filepath.Glob(filepath.Join("..", "..", "testdata", "golden", "*.json"))
	if err != nil || len(paths) != 3 {
		t.Fatalf("expected 3 golden fixtures, got %d (err=%v)", len(paths), err)
	}
	for _, p := range paths {
		raw, err := os.ReadFile(p)
		if err != nil {
			t.Fatalf("read %s: %v", p, err)
		}
		var f GoldenFixture
		if err := json.Unmarshal(raw, &f); err != nil {
			t.Fatalf("unmarshal %s: %v", p, err)
		}
		extracted, err := extractGoldenExpected(f.EnvelopeXdr, f.ResultMetaXdr, f.LedgerEntries, f.Expected.Successful)
		if err != nil {
			t.Fatalf("extractGoldenExpected(%s): %v", p, err)
		}
		diffs := compareGoldenFields(f.Expected, &SimulationResponse{
			Status:      map[bool]string{true: "success", false: "error"}[extracted.Successful],
			ReturnValue: extracted.ReturnValue,
			ContractEvents: func() []string {
				if extracted.ContractEvents != nil {
					return *extracted.ContractEvents
				}
				return nil
			}(),
			LedgerChanges: func() map[string]*string {
				if extracted.LedgerChanges != nil {
					return *extracted.LedgerChanges
				}
				return nil
			}(),
			HostError: extracted.Error,
		}, func() error {
			if extracted.Successful {
				return nil
			}
			return fmt.Errorf("%s", extracted.Error)
		}())
		for _, field := range goldenFieldOrder {
			if len(diffs.byField[field]) > 0 {
				t.Errorf("%s expected field %s out of sync with ResultMetaXdr: %v", p, field, diffs.byField[field])
			}
		}
		if f.Expected.Successful {
			if f.Expected.ReturnValue == "" || f.Expected.ContractEvents == nil || f.Expected.LedgerChanges == nil {
				t.Errorf("%s is missing expected success fields: %+v", p, f.Expected)
			}
		} else if f.Expected.Error == "" {
			t.Errorf("%s is missing expected.error", p)
		}
	}
}

func TestCompareGoldenFieldsReportsEveryDifference(t *testing.T) {
	_, _, k1, e1Seq500 := testLedgerKeyAndEntry(t, 1, 10, 500)
	_, _, _, e1Seq0 := testLedgerKeyAndEntry(t, 1, 10, 0)
	_, _, k2, e2Want := testLedgerKeyAndEntry(t, 2, 20, 500)
	_, _, _, e2Got := testLedgerKeyAndEntry(t, 2, 99, 0)
	_, _, k3, _ := testLedgerKeyAndEntry(t, 3, 30, 500)

	// Matching LastModifiedLedgerSeq=0 vs non-zero should pass with zero diffs.
	matchExpected := GoldenExpected{
		Successful:     true,
		ReturnValue:    "AAAAAQ==",
		ContractEvents: &[]string{"ev1", "ev2"},
		LedgerChanges: &map[string]*string{
			k1: ptrString(e1Seq500),
			k3: nil,
		},
	}
	matchResp := &SimulationResponse{
		Status:         "success",
		ReturnValue:    "AAAAAQ==",
		ContractEvents: []string{"ev1", "ev2"},
		LedgerChanges: map[string]*string{
			k1: ptrString(e1Seq0),
			k3: nil,
		},
	}
	clean := compareGoldenFields(matchExpected, matchResp, nil)
	for _, field := range goldenFieldOrder {
		if len(clean.byField[field]) != 0 {
			t.Fatalf("expected clean match for %s, got %v", field, clean.byField[field])
		}
	}

	// Multiple differences across every field must all be collected, not stop at first.
	wantEvents := []string{"ev1", "ev2", "ev3"}
	wantChanges := map[string]*string{
		k1: ptrString(e1Seq500),
		k2: ptrString(e2Want),
		k3: nil,
	}
	multiExpected := GoldenExpected{
		Successful:     false,
		ReturnValue:    "AAAAAQ==",
		ContractEvents: &wantEvents,
		LedgerChanges:  &wantChanges,
		Error:          "Contract, #9",
	}
	multiResp := &SimulationResponse{
		Status:         "success",
		ReturnValue:    "AAAAAw==",
		ContractEvents: []string{"ev1", "wrong"},
		LedgerChanges: map[string]*string{
			k2: ptrString(e2Got),
			k3: ptrString(e1Seq0), // deleted key written unexpectedly
		},
		HostError: "Budget, ExceededLimit",
	}
	report := compareGoldenFields(multiExpected, multiResp, nil)
	for _, field := range []string{"successful", "return_value", "contract_events", "ledger_changes", "error"} {
		if len(report.byField[field]) == 0 {
			t.Errorf("expected mismatch recorded for field %q, got none", field)
		}
	}
	// Verify ledger_changes recorded both missing k1, mismatched k2, and deleted k3 mismatch.
	if len(report.byField["ledger_changes"]) != 3 {
		t.Errorf("expected 3 ledger_changes diffs, got %d: %v", len(report.byField["ledger_changes"]), report.byField["ledger_changes"])
	}
	// Verify contract_events reported both count mismatch, index mismatch, and missing element.
	if len(report.byField["contract_events"]) != 3 {
		t.Errorf("expected 3 contract_events diffs, got %d: %v", len(report.byField["contract_events"]), report.byField["contract_events"])
	}
}

func TestExtractReplayHostErrorFromErstError(t *testing.T) {
	payload, err := json.Marshal(StructuredError{
		ErrorType: "HostError",
		Message:   "Host(HostError: Error(Budget, ExceededLimit))",
		HostError: "Contract, #9",
	})
	if err != nil {
		t.Fatal(err)
	}
	erstErr := (&ipc.Error{Message: string(payload)}).ToErstError()
	if got := extractReplayHostError(nil, erstErr); got != "Contract, #9" {
		t.Fatalf("got %q, want %q", got, "Contract, #9")
	}

	fallbackErr := ierrors.WrapSimCrash(fmt.Errorf("HostError: Error(Budget, ExceededLimit)"), "")
	if got := extractReplayHostError(nil, fallbackErr); got != "Budget, ExceededLimit" {
		t.Fatalf("got fallback %q, want %q", got, "Budget, ExceededLimit")
	}
}
