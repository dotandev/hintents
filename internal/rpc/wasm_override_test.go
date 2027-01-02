// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package rpc

import (
	"crypto/sha256"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stellar/go-stellar-sdk/strkey"
	"github.com/stellar/go-stellar-sdk/xdr"
)

func testContractID(t *testing.T, b byte) (string, xdr.ContractId) {
	t.Helper()
	var id xdr.ContractId
	for i := range id {
		id[i] = b
	}
	s, err := strkey.Encode(strkey.VersionByteContract, id[:])
	if err != nil {
		t.Fatal(err)
	}
	return s, id
}

func writeWasm(t *testing.T, body string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "contract.wasm")
	if err := os.WriteFile(path, append([]byte{0x00, 'a', 's', 'm', 1, 0, 0, 0}, body...), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func mustB64(t *testing.T, v interface{ MarshalBinary() ([]byte, error) }) string {
	t.Helper()
	s, err := xdr.MarshalBase64(v)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// replayState builds a replay state holding a WASM contract instance that
// points at deployedHash, and the deployed code.
func replayState(t *testing.T, id xdr.ContractId, executable xdr.ContractExecutable) map[string]string {
	t.Helper()
	contract := xdr.ScAddress{Type: xdr.ScAddressTypeScAddressTypeContract, ContractId: &id}
	instanceVal := xdr.ScVal{Type: xdr.ScValTypeScvLedgerKeyContractInstance}
	key := xdr.LedgerKey{Type: xdr.LedgerEntryTypeContractData, ContractData: &xdr.LedgerKeyContractData{
		Contract: contract, Key: instanceVal, Durability: xdr.ContractDataDurabilityPersistent,
	}}
	entry := xdr.LedgerEntry{
		LastModifiedLedgerSeq: 77,
		Data: xdr.LedgerEntryData{Type: xdr.LedgerEntryTypeContractData, ContractData: &xdr.ContractDataEntry{
			Contract:   contract,
			Key:        instanceVal,
			Durability: xdr.ContractDataDurabilityPersistent,
			Val: xdr.ScVal{Type: xdr.ScValTypeScvContractInstance, Instance: &xdr.ScContractInstance{
				Executable: executable,
			}},
		}},
	}
	return map[string]string{mustB64(t, key): mustB64(t, entry)}
}

func wasmExecutable(hash xdr.Hash) xdr.ContractExecutable {
	return xdr.ContractExecutable{Type: xdr.ContractExecutableTypeContractExecutableWasm, WasmHash: &hash}
}

func TestApplyWasmOverrideRewritesInstanceAndAddsCode(t *testing.T) {
	cid, id := testContractID(t, 7)
	deployed := xdr.Hash{1, 2, 3}
	state := replayState(t, id, wasmExecutable(deployed))
	before := make(map[string]string, len(state))
	for k, v := range state {
		before[k] = v
	}

	path := writeWasm(t, "local build")
	overrides, err := LoadWasmOverrides([]string{cid + "=" + path})
	if err != nil {
		t.Fatalf("LoadWasmOverrides: %v", err)
	}
	code, _ := os.ReadFile(path)
	wantHash := xdr.Hash(sha256.Sum256(code))
	if overrides[0].Hash != wantHash {
		t.Fatalf("hash = %x, want %x", overrides[0].Hash, wantHash)
	}

	got, err := ApplyWasmOverrides(state, overrides)
	if err != nil {
		t.Fatalf("ApplyWasmOverrides: %v", err)
	}

	// The instance now points at the local code's hash.
	for k := range before {
		var instance xdr.LedgerEntry
		if err := xdr.SafeUnmarshalBase64(got[k], &instance); err != nil {
			t.Fatal(err)
		}
		exe := instance.Data.ContractData.Val.Instance.Executable
		if exe.WasmHash == nil || *exe.WasmHash != wantHash {
			t.Errorf("instance executable hash = %v, want %x", exe.WasmHash, wantHash)
		}
	}

	// The code entry for the local build was added.
	codeKey := mustB64(t, xdr.LedgerKey{
		Type: xdr.LedgerEntryTypeContractCode, ContractCode: &xdr.LedgerKeyContractCode{Hash: wantHash},
	})
	encoded, ok := got[codeKey]
	if !ok {
		t.Fatal("no ContractCode entry for the local WASM")
	}
	var codeEntry xdr.LedgerEntry
	if err := xdr.SafeUnmarshalBase64(encoded, &codeEntry); err != nil {
		t.Fatal(err)
	}
	if string(codeEntry.Data.ContractCode.Code) != string(code) || codeEntry.Data.ContractCode.Hash != wantHash {
		t.Error("ContractCode entry does not hold the local WASM")
	}
	if codeEntry.LastModifiedLedgerSeq != 77 {
		t.Errorf("code last-modified = %d, want the instance's 77", codeEntry.LastModifiedLedgerSeq)
	}

	// The caller's map is untouched.
	for k, v := range before {
		if state[k] != v {
			t.Error("ApplyWasmOverrides modified its input")
		}
	}
	if len(state) != len(before) {
		t.Error("ApplyWasmOverrides added entries to its input")
	}
}

func TestApplyWasmOverrideErrors(t *testing.T) {
	cid, id := testContractID(t, 7)
	path := writeWasm(t, "x")

	t.Run("contract not in replay state", func(t *testing.T) {
		otherCID, _ := testContractID(t, 8)
		overrides, err := LoadWasmOverrides([]string{otherCID + "=" + path})
		if err != nil {
			t.Fatal(err)
		}
		_, err = ApplyWasmOverrides(replayState(t, id, wasmExecutable(xdr.Hash{1})), overrides)
		if err == nil || !strings.Contains(err.Error(), "contract instance not found") {
			t.Errorf("err = %v, want 'contract instance not found'", err)
		}
	})

	t.Run("stellar asset contract", func(t *testing.T) {
		overrides, err := LoadWasmOverrides([]string{cid + "=" + path})
		if err != nil {
			t.Fatal(err)
		}
		sac := xdr.ContractExecutable{Type: xdr.ContractExecutableTypeContractExecutableStellarAsset}
		_, err = ApplyWasmOverrides(replayState(t, id, sac), overrides)
		if err == nil || !strings.Contains(err.Error(), "is not WASM") {
			t.Errorf("err = %v, want an 'is not WASM' error", err)
		}
	})
}

func TestLoadWasmOverridesRejectsBadInput(t *testing.T) {
	cid, _ := testContractID(t, 7)
	wasm := writeWasm(t, "x")
	notWasm := filepath.Join(t.TempDir(), "notes.txt")
	if err := os.WriteFile(notWasm, []byte("hello"), 0o600); err != nil {
		t.Fatal(err)
	}

	cases := map[string][]string{
		"missing separator":  {cid},
		"empty path":         {cid + "="},
		"not a contract id":  {"GABC=" + wasm},
		"missing file":       {cid + "=" + filepath.Join(t.TempDir(), "nope.wasm")},
		"not a wasm module":  {cid + "=" + notWasm},
		"duplicate contract": {cid + "=" + wasm, cid + "=" + wasm},
	}
	for name, specs := range cases {
		t.Run(name, func(t *testing.T) {
			if _, err := LoadWasmOverrides(specs); err == nil {
				t.Errorf("LoadWasmOverrides(%q) succeeded, want an error", specs)
			}
		})
	}
}

func TestWasmOverrideSummaryMarksLocalCode(t *testing.T) {
	cid, _ := testContractID(t, 7)
	overrides, err := LoadWasmOverrides([]string{cid + "=" + writeWasm(t, "x")})
	if err != nil {
		t.Fatal(err)
	}
	s := overrides[0].Summary()
	if !strings.HasPrefix(s, "Replayed with local WASM for "+cid[:4]+"…"+cid[len(cid)-4:]+" (hash ") ||
		!strings.HasSuffix(s, "), not the deployed code.") {
		t.Errorf("summary = %q", s)
	}
}
