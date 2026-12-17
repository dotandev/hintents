// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package cmd

import (
	"bytes"
	"errors"
	"math/big"
	"strings"
	"testing"

	"github.com/stellar/go-stellar-sdk/xdr"
)

// specWasm builds a minimal WASM module whose only content is a
// contractspecv0 custom section describing fns. buildLocalInvocation reads
// nothing else, so the module does not need code.
func specWasm(t *testing.T, fns ...xdr.ScSpecFunctionV0) []byte {
	t.Helper()
	var spec bytes.Buffer
	for i := range fns {
		entry := xdr.ScSpecEntry{Kind: xdr.ScSpecEntryKindScSpecEntryFunctionV0, FunctionV0: &fns[i]}
		b, err := entry.MarshalBinary()
		if err != nil {
			t.Fatal(err)
		}
		spec.Write(b)
	}
	name := "contractspecv0"
	var body bytes.Buffer
	body.Write(uleb(uint64(len(name))))
	body.WriteString(name)
	body.Write(spec.Bytes())

	wasm := []byte{0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00}
	wasm = append(wasm, 0x00)
	wasm = append(wasm, uleb(uint64(body.Len()))...)
	return append(wasm, body.Bytes()...)
}

func uleb(v uint64) []byte {
	var out []byte
	for {
		b := byte(v & 0x7f)
		v >>= 7
		if v != 0 {
			out = append(out, b|0x80)
			continue
		}
		return append(out, b)
	}
}

func fn(name string, inputs ...xdr.ScSpecFunctionInputV0) xdr.ScSpecFunctionV0 {
	return xdr.ScSpecFunctionV0{Name: xdr.ScSymbol(name), Inputs: inputs}
}

func in(name string, t xdr.ScSpecTypeDef) xdr.ScSpecFunctionInputV0 {
	return xdr.ScSpecFunctionInputV0{Name: name, Type: t}
}

func typ(t xdr.ScSpecType) xdr.ScSpecTypeDef { return xdr.ScSpecTypeDef{Type: t} }

const testAccount = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7"

func TestBuildLocalInvocation_SingleFunctionNeedsNoName(t *testing.T) {
	wasm := specWasm(t, fn("hello", in("to", typ(xdr.ScSpecTypeScSpecTypeSymbol))))
	inv, err := buildLocalInvocation(wasm, "", []string{"world"})
	if err != nil {
		t.Fatal(err)
	}
	if inv.Function != "hello" {
		t.Fatalf("function = %q, want hello", inv.Function)
	}
	if !strings.HasPrefix(inv.ContractID, "C") || !strings.HasPrefix(inv.SourceAccount, "G") {
		t.Fatalf("unexpected ids %q %q", inv.ContractID, inv.SourceAccount)
	}

	var env xdr.TransactionEnvelope
	if err := xdr.SafeUnmarshalBase64(inv.EnvelopeXdr, &env); err != nil {
		t.Fatalf("envelope does not decode: %v", err)
	}
	op := env.V1.Tx.Operations[0].Body.InvokeHostFunctionOp
	if op == nil || string(op.HostFunction.InvokeContract.FunctionName) != "hello" {
		t.Fatal("envelope does not invoke hello")
	}
	if got := op.HostFunction.InvokeContract.Args[0].Sym; got == nil || string(*got) != "world" {
		t.Fatalf("argument = %v, want symbol world", got)
	}

	// Account, contract code, contract instance, and a TTL for each of the
	// two contract entries.
	kinds := map[xdr.LedgerEntryType]int{}
	for _, v := range inv.LedgerEntries {
		var e xdr.LedgerEntry
		if err := xdr.SafeUnmarshalBase64(v, &e); err != nil {
			t.Fatal(err)
		}
		kinds[e.Data.Type]++
	}
	want := map[xdr.LedgerEntryType]int{
		xdr.LedgerEntryTypeAccount:      1,
		xdr.LedgerEntryTypeContractCode: 1,
		xdr.LedgerEntryTypeContractData: 1,
		xdr.LedgerEntryTypeTtl:          2,
	}
	for k, n := range want {
		if kinds[k] != n {
			t.Errorf("%v entries = %d, want %d", k, kinds[k], n)
		}
	}
}

func TestBuildLocalInvocation_ChoosingFunctions(t *testing.T) {
	wasm := specWasm(t, fn("a"), fn("b"), fn("__constructor"))

	_, err := buildLocalInvocation(wasm, "", nil)
	if err == nil || !strings.Contains(err.Error(), "--function (a, b)") {
		t.Fatalf("want a list of functions without the constructor, got %v", err)
	}
	if _, err := buildLocalInvocation(wasm, "missing", nil); err == nil || !strings.Contains(err.Error(), `no function "missing"`) {
		t.Fatalf("unknown function: got %v", err)
	}
	if _, err := buildLocalInvocation(wasm, "b", nil); err != nil {
		t.Fatal(err)
	}
}

func TestBuildLocalInvocation_ArgumentCount(t *testing.T) {
	wasm := specWasm(t, fn("pay", in("to", typ(xdr.ScSpecTypeScSpecTypeAddress)), in("amount", typ(xdr.ScSpecTypeScSpecTypeI128))))
	_, err := buildLocalInvocation(wasm, "pay", []string{testAccount})
	if err == nil || !strings.Contains(err.Error(), "takes 2 argument(s) (to: Address, amount: I128), got 1") {
		t.Fatalf("got %v", err)
	}
}

func TestBuildLocalInvocation_NoSpec(t *testing.T) {
	wasm := []byte{0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00}
	if _, err := buildLocalInvocation(wasm, "", nil); err == nil {
		t.Fatal("want an error asking for --function")
	}
	if _, err := buildLocalInvocation(wasm, "f", []string{"1"}); err == nil {
		t.Fatal("want an error: untyped arguments")
	}
	if _, err := buildLocalInvocation(wasm, "f", nil); err != nil {
		t.Fatal(err)
	}
}

func TestScValFromString(t *testing.T) {
	vec := xdr.ScSpecTypeDef{Type: xdr.ScSpecTypeScSpecTypeVec, Vec: &xdr.ScSpecTypeVec{ElementType: typ(xdr.ScSpecTypeScSpecTypeU32)}}
	opt := xdr.ScSpecTypeDef{Type: xdr.ScSpecTypeScSpecTypeOption, Option: &xdr.ScSpecTypeOption{ValueType: typ(xdr.ScSpecTypeScSpecTypeString)}}
	bytesN := xdr.ScSpecTypeDef{Type: xdr.ScSpecTypeScSpecTypeBytesN, BytesN: &xdr.ScSpecTypeBytesN{N: 2}}

	cases := []struct {
		name string
		t    xdr.ScSpecTypeDef
		in   string
		want xdr.ScValType
		err  bool
	}{
		{"bool", typ(xdr.ScSpecTypeScSpecTypeBool), "true", xdr.ScValTypeScvBool, false},
		{"u32", typ(xdr.ScSpecTypeScSpecTypeU32), "7", xdr.ScValTypeScvU32, false},
		{"u32 negative", typ(xdr.ScSpecTypeScSpecTypeU32), "-1", 0, true},
		{"i128", typ(xdr.ScSpecTypeScSpecTypeI128), "-5", xdr.ScValTypeScvI128, false},
		{"u128 huge", typ(xdr.ScSpecTypeScSpecTypeU128), "340282366920938463463374607431768211456", 0, true},
		{"account", typ(xdr.ScSpecTypeScSpecTypeAddress), testAccount, xdr.ScValTypeScvAddress, false},
		{"bad address", typ(xdr.ScSpecTypeScSpecTypeAddress), "bob", 0, true},
		{"string", typ(xdr.ScSpecTypeScSpecTypeString), "Demo Token", xdr.ScValTypeScvString, false},
		{"bytesN", bytesN, "0xabcd", xdr.ScValTypeScvBytes, false},
		{"bytesN wrong length", bytesN, "abcdef", 0, true},
		{"vec", vec, "[1, 2, 3]", xdr.ScValTypeScvVec, false},
		{"option none", opt, "null", xdr.ScValTypeScvVoid, false},
		{"option some", opt, "x", xdr.ScValTypeScvString, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, err := scValFromString(c.t, c.in, nil)
			if c.err {
				if err == nil {
					t.Fatalf("want an error, got %v", got.Type)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if got.Type != c.want {
				t.Fatalf("type = %v, want %v", got.Type, c.want)
			}
		})
	}
}

func TestSplit128(t *testing.T) {
	hi, lo, err := split128(big.NewInt(-1), true)
	if err != nil || hi != ^uint64(0) || lo != ^uint64(0) {
		t.Fatalf("-1 = %x %x %v", hi, lo, err)
	}
	n, _ := new(big.Int).SetString("18446744073709551616", 10) // 2^64
	hi, lo, err = split128(n, false)
	if err != nil || hi != 1 || lo != 0 {
		t.Fatalf("2^64 = %x %x %v", hi, lo, err)
	}
	if _, _, err := split128(big.NewInt(-1), false); err == nil {
		t.Fatal("a negative u128 must be rejected")
	}
}

func TestLocalFailureMessage(t *testing.T) {
	err := errors.New(`SIM_EXECUTION_FAILED: : {"error_type":"HostError","message":"Host(Error(WasmVm, InvalidAction))","details":"x"}: : {"error_type":"HostError"}`)
	if got := localFailureMessage(err); got != "Host(Error(WasmVm, InvalidAction))" {
		t.Fatalf("got %q", got)
	}
	if got := localFailureMessage(errors.New("plain")); got != "" {
		t.Fatalf("got %q", got)
	}
}
