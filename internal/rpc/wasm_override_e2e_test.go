// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package rpc_test

import (
	"context"
	"crypto/sha256"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	ierrors "github.com/dotandev/hintents/internal/errors"
	"github.com/dotandev/hintents/internal/rpc"
	"github.com/dotandev/hintents/internal/simulator"
	"github.com/stellar/go-stellar-sdk/keypair"
	"github.com/stellar/go-stellar-sdk/strkey"
	"github.com/stellar/go-stellar-sdk/xdr"
)

// sorobanContract assembles the smallest Soroban contract with one exported
// function, `run() -> Val`. With trap the function executes `unreachable`;
// without, it returns Void. Hand-assembled so the test needs no toolchain.
func sorobanContract(t *testing.T, trap bool) []byte {
	t.Helper()
	section := func(id byte, payload []byte) []byte {
		return append([]byte{id, byte(len(payload))}, payload...)
	}
	body := []byte{0x00, 0x42, 0x02, 0x0b} // no locals; i64.const 2 (Void); end
	if trap {
		body = []byte{0x00, 0x00, 0x0b} // no locals; unreachable; end
	}
	meta, err := xdr.ScEnvMetaEntry{
		Kind: xdr.ScEnvMetaKindScEnvMetaKindInterfaceVersion,
		InterfaceVersion: &xdr.ScEnvMetaEntryInterfaceVersion{
			Protocol:   22,
			PreRelease: 0,
		},
	}.MarshalBinary()
	if err != nil {
		t.Fatal(err)
	}
	name := "contractenvmetav0"

	wasm := []byte{0x00, 'a', 's', 'm', 0x01, 0x00, 0x00, 0x00}
	wasm = append(wasm, section(0x01, []byte{0x01, 0x60, 0x00, 0x01, 0x7e})...)                      // type: () -> i64
	wasm = append(wasm, section(0x03, []byte{0x01, 0x00})...)                                        // function 0 has type 0
	wasm = append(wasm, section(0x07, []byte{0x01, 0x03, 'r', 'u', 'n', 0x00, 0x00})...)             // export "run"
	wasm = append(wasm, section(0x0a, append([]byte{0x01, byte(len(body))}, body...))...)            // code
	wasm = append(wasm, section(0x00, append(append([]byte{byte(len(name))}, name...), meta...))...) // env meta
	return wasm
}

func b64(t *testing.T, v interface{ MarshalBinary() ([]byte, error) }) string {
	t.Helper()
	s, err := xdr.MarshalBase64(v)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// TestWasmOverrideChangesReplayOutcome replays the same transaction twice:
// against the deployed code, which traps, and with --wasm-override pointing
// at a local build that returns. The override must turn the failure into a
// success.
func TestWasmOverrideChangesReplayOutcome(t *testing.T) {
	runner, err := simulator.NewRunnerInterface()
	if err != nil {
		if erstErr, ok := err.(*ierrors.ErstError); ok && erstErr.Code == ierrors.ErstSimulatorNotFound {
			t.Skipf("erst-sim binary not available (set ERST_SIM_PATH or build it first): %v", err)
		}
		t.Fatalf("failed to resolve erst-sim runner: %v", err)
	}
	defer runner.Close()

	var id xdr.ContractId
	for i := range id {
		id[i] = 0x42
	}
	contractID, err := strkey.Encode(strkey.VersionByteContract, id[:])
	if err != nil {
		t.Fatal(err)
	}
	contract := xdr.ScAddress{Type: xdr.ScAddressTypeScAddressTypeContract, ContractId: &id}

	deployed := sorobanContract(t, true)
	deployedHash := xdr.Hash(sha256.Sum256(deployed))
	codeKey := xdr.LedgerKey{Type: xdr.LedgerEntryTypeContractCode, ContractCode: &xdr.LedgerKeyContractCode{Hash: deployedHash}}
	instanceScVal := xdr.ScVal{Type: xdr.ScValTypeScvLedgerKeyContractInstance}
	instanceKey := xdr.LedgerKey{Type: xdr.LedgerEntryTypeContractData, ContractData: &xdr.LedgerKeyContractData{
		Contract: contract, Key: instanceScVal, Durability: xdr.ContractDataDurabilityPersistent,
	}}
	entries := map[string]string{
		b64(t, codeKey): b64(t, xdr.LedgerEntry{
			LastModifiedLedgerSeq: 10,
			Data: xdr.LedgerEntryData{Type: xdr.LedgerEntryTypeContractCode, ContractCode: &xdr.ContractCodeEntry{
				Hash: deployedHash, Code: deployed,
			}},
		}),
		b64(t, instanceKey): b64(t, xdr.LedgerEntry{
			LastModifiedLedgerSeq: 10,
			Data: xdr.LedgerEntryData{Type: xdr.LedgerEntryTypeContractData, ContractData: &xdr.ContractDataEntry{
				Contract:   contract,
				Key:        instanceScVal,
				Durability: xdr.ContractDataDurabilityPersistent,
				Val: xdr.ScVal{Type: xdr.ScValTypeScvContractInstance, Instance: &xdr.ScContractInstance{
					Executable: xdr.ContractExecutable{Type: xdr.ContractExecutableTypeContractExecutableWasm, WasmHash: &deployedHash},
				}},
			}},
		}),
	}

	// The transaction as it ran on chain: it calls run() and declares the
	// deployed contract's instance and code read-only.
	source := keypair.MustRandom()
	tx := xdr.Transaction{
		SourceAccount: xdr.MustMuxedAddress(source.Address()),
		Fee:           1_000_000,
		SeqNum:        2,
		Cond:          xdr.Preconditions{Type: xdr.PreconditionTypePrecondNone},
		Memo:          xdr.Memo{Type: xdr.MemoTypeMemoNone},
		Operations: []xdr.Operation{{Body: xdr.OperationBody{
			Type: xdr.OperationTypeInvokeHostFunction,
			InvokeHostFunctionOp: &xdr.InvokeHostFunctionOp{HostFunction: xdr.HostFunction{
				Type: xdr.HostFunctionTypeHostFunctionTypeInvokeContract,
				InvokeContract: &xdr.InvokeContractArgs{
					ContractAddress: contract,
					FunctionName:    xdr.ScSymbol("run"),
				},
			}},
		}}},
		Ext: xdr.TransactionExt{V: 1, SorobanData: &xdr.SorobanTransactionData{
			Resources: xdr.SorobanResources{
				Footprint:    xdr.LedgerFootprint{ReadOnly: []xdr.LedgerKey{instanceKey, codeKey}},
				Instructions: 10_000_000,
			},
			ResourceFee: 100_000,
		}},
	}
	envelope := b64(t, xdr.TransactionEnvelope{Type: xdr.EnvelopeTypeEnvelopeTypeTx, V1: &xdr.TransactionV1Envelope{Tx: tx}})
	// The runner requires result metadata; an empty V3 meta stands in for the
	// on-chain one.
	resultMeta := b64(t, xdr.TransactionMeta{V: 3, V3: &xdr.TransactionMetaV3{}})

	// replay reports whether the replay succeeded and, if not, why. The
	// runner returns a failed simulation as an error.
	replay := func(state map[string]string) (bool, string) {
		t.Helper()
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()
		resp, err := runner.Run(ctx, &simulator.SimulationRequest{
			EnvelopeXdr:    envelope,
			ResultMetaXdr:  resultMeta,
			LedgerEntries:  state,
			LedgerSequence: 1_000,
		})
		if err != nil {
			return false, err.Error()
		}
		return resp.Status == "success", resp.Error
	}

	ok, why := replay(entries)
	if ok {
		t.Fatal("the deployed code traps, but the replay succeeded")
	}
	if !strings.Contains(why, "UnreachableCodeReached") {
		t.Fatalf("the deployed code should fail by trapping, got: %s", why)
	}

	localPath := filepath.Join(t.TempDir(), "fixed.wasm")
	if err := os.WriteFile(localPath, sorobanContract(t, false), 0o600); err != nil {
		t.Fatal(err)
	}
	overrides, err := rpc.LoadWasmOverrides([]string{contractID + "=" + localPath})
	if err != nil {
		t.Fatal(err)
	}
	overridden, err := rpc.ApplyWasmOverrides(entries, overrides)
	if err != nil {
		t.Fatal(err)
	}

	if ok, why := replay(overridden); !ok {
		t.Fatalf("with the local build the replay should succeed, got: %s", why)
	}
}
