// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package rpc

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"strings"

	"github.com/stellar/go-stellar-sdk/strkey"
	"github.com/stellar/go-stellar-sdk/xdr"
)

// wasmMagic is the header every WebAssembly module starts with.
var wasmMagic = []byte{0x00, 'a', 's', 'm'}

// WasmOverride replaces a deployed contract's code with a local WASM build
// for one replay, so a fix can be checked against the exact ledger state
// that broke.
type WasmOverride struct {
	// ContractID is the contract's strkey (C...).
	ContractID string
	// Path is the local WASM file the code was read from.
	Path string
	// Code is the WASM module.
	Code []byte
	// Hash is the SHA-256 of Code, the key of its ContractCode entry.
	Hash xdr.Hash
}

// ParseWasmOverride parses a "<contract-id>=<path.wasm>" flag value and reads
// the WASM file.
func ParseWasmOverride(spec string) (WasmOverride, error) {
	id, path, ok := strings.Cut(spec, "=")
	id, path = strings.TrimSpace(id), strings.TrimSpace(path)
	if !ok || id == "" || path == "" {
		return WasmOverride{}, fmt.Errorf("invalid --wasm-override %q: expected <contract-id>=<path.wasm>", spec)
	}
	if _, err := strkey.Decode(strkey.VersionByteContract, id); err != nil {
		return WasmOverride{}, fmt.Errorf("invalid --wasm-override %q: %q is not a contract ID (C...): %w", spec, id, err)
	}
	code, err := os.ReadFile(path)
	if err != nil {
		return WasmOverride{}, fmt.Errorf("invalid --wasm-override %q: cannot read WASM: %w", spec, err)
	}
	if !bytes.HasPrefix(code, wasmMagic) {
		return WasmOverride{}, fmt.Errorf("invalid --wasm-override %q: %s is not a WASM module", spec, path)
	}
	return WasmOverride{
		ContractID: id,
		Path:       path,
		Code:       code,
		Hash:       xdr.Hash(sha256.Sum256(code)),
	}, nil
}

// LoadWasmOverrides parses every --wasm-override value. A contract may be
// overridden only once.
func LoadWasmOverrides(specs []string) ([]WasmOverride, error) {
	overrides := make([]WasmOverride, 0, len(specs))
	seen := make(map[string]bool, len(specs))
	for _, spec := range specs {
		o, err := ParseWasmOverride(spec)
		if err != nil {
			return nil, err
		}
		if seen[o.ContractID] {
			return nil, fmt.Errorf("--wasm-override given twice for %s", o.ContractID)
		}
		seen[o.ContractID] = true
		overrides = append(overrides, o)
	}
	return overrides, nil
}

// Summary is the line erst prints so a replay with local code is never
// mistaken for one with the deployed code.
func (o WasmOverride) Summary() string {
	return fmt.Sprintf("Replayed with local WASM for %s (hash %s), not the deployed code.",
		abbreviate(o.ContractID, 4), hex.EncodeToString(o.Hash[:])[:12]+"…")
}

func abbreviate(s string, keep int) string {
	if len(s) <= 2*keep+1 {
		return s
	}
	return s[:keep] + "…" + s[len(s)-keep:]
}

// ApplyWasmOverrides returns a copy of the replay state in which each
// overridden contract runs the local code (see
// ApplyWasmOverrideToLedgerEntries: a ContractCode entry is added and the
// contract's instance is repointed at its hash). The deployed code entry is
// left in place and the input map is not modified.
//
// It fails if a contract's instance is not in the replay state (the
// transaction does not use that contract) or if the contract is not a WASM
// contract.
func ApplyWasmOverrides(entries map[string]string, overrides []WasmOverride) (map[string]string, error) {
	if len(overrides) == 0 {
		return entries, nil
	}
	out := make(map[string]string, len(entries)+len(overrides))
	for k, v := range entries {
		out[k] = v
	}
	for _, o := range overrides {
		if _, err := ApplyWasmOverrideToLedgerEntries(out, o.ContractID, o.Code); err != nil {
			return nil, fmt.Errorf("--wasm-override %s: %w (only WASM contracts the transaction uses can be overridden)", o.ContractID, err)
		}
	}
	return out, nil
}
