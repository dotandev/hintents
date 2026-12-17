// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package cmd

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math/big"
	"sort"
	"strconv"
	"strings"

	"github.com/dotandev/hintents/internal/abi"
	"github.com/stellar/go-stellar-sdk/keypair"
	"github.com/stellar/go-stellar-sdk/strkey"
	"github.com/stellar/go-stellar-sdk/xdr"
)

// Local replay (`erst debug --wasm`, `erst run`) has no transaction on the
// network to replay, so it builds one: the WASM is installed as contract
// code, a contract instance points at it, and a transaction from a funded
// local account invokes one of its functions. Arguments are typed from the
// contract's own spec, so `--args 100` becomes an i128 when the function
// takes an i128.

const (
	// localLedgerSequence is the ledger the local invocation runs at.
	localLedgerSequence uint32 = 1_000
	// localEntryTTL keeps the installed entries live well past the run.
	localEntryTTL uint32 = 1_000_000
)

// localInvocation is everything the simulator needs to run a local call.
type localInvocation struct {
	EnvelopeXdr    string
	LedgerEntries  map[string]string
	LedgerSequence uint32
	Function       string
	ContractID     string
	SourceAccount  string
	Args           []xdr.ScVal
}

// contractFunctions returns the callable functions in a contract spec, in
// spec order, leaving out the constructor.
func contractFunctions(spec *abi.ContractSpec) []xdr.ScSpecFunctionV0 {
	var out []xdr.ScSpecFunctionV0
	for _, fn := range spec.Functions {
		if string(fn.Name) == "__constructor" {
			continue
		}
		out = append(out, fn)
	}
	return out
}

func functionNames(fns []xdr.ScSpecFunctionV0) string {
	names := make([]string, 0, len(fns))
	for _, fn := range fns {
		names = append(names, string(fn.Name))
	}
	sort.Strings(names)
	return strings.Join(names, ", ")
}

// readContractSpec decodes the contractspecv0 section, or returns nil when the
// WASM has none.
func readContractSpec(wasm []byte) (*abi.ContractSpec, error) {
	section, err := abi.ExtractCustomSection(wasm, "contractspecv0")
	if err != nil || len(section) == 0 {
		return nil, nil //nolint:nilerr // a missing spec is not an error here
	}
	return abi.DecodeContractSpec(section)
}

// buildLocalInvocation prepares a call to function with rawArgs against the
// given WASM. When function is empty and the contract has exactly one
// function, that function is used.
func buildLocalInvocation(wasm []byte, function string, rawArgs []string) (*localInvocation, error) {
	spec, err := readContractSpec(wasm)
	if err != nil {
		return nil, fmt.Errorf("reading the contract spec: %w", err)
	}

	var fn *xdr.ScSpecFunctionV0
	if spec != nil {
		fns := contractFunctions(spec)
		switch {
		case function == "" && len(fns) == 1:
			fn = &fns[0]
		case function == "":
			return nil, fmt.Errorf("the contract has %d functions; choose one with --function (%s)", len(fns), functionNames(fns))
		default:
			for i := range fns {
				if string(fns[i].Name) == function {
					fn = &fns[i]
					break
				}
			}
			if fn == nil {
				return nil, fmt.Errorf("the contract has no function %q; it has: %s", function, functionNames(fns))
			}
		}
		function = string(fn.Name)
	} else if function == "" {
		return nil, fmt.Errorf("the WASM has no contract spec, so name the function to call with --function")
	}

	args, err := localArgs(fn, rawArgs, spec)
	if err != nil {
		return nil, err
	}

	codeHash := xdr.Hash(sha256.Sum256(wasm))
	contractID := xdr.ContractId(sha256.Sum256(append([]byte("erst-local-contract:"), codeHash[:]...)))
	contractAddr := xdr.ScAddress{Type: xdr.ScAddressTypeScAddressTypeContract, ContractId: &contractID}

	seed := sha256.Sum256([]byte("erst-local-source-account"))
	source, err := keypair.FromRawSeed(seed)
	if err != nil {
		return nil, err
	}
	sourceID := xdr.MustAddress(source.Address())

	entries := map[string]string{}
	add := func(key xdr.LedgerKey, data xdr.LedgerEntryData, withTTL bool) error {
		if err := putEntry(entries, key, xdr.LedgerEntry{LastModifiedLedgerSeq: xdr.Uint32(localLedgerSequence), Data: data}); err != nil {
			return err
		}
		if !withTTL {
			return nil
		}
		keyBytes, err := key.MarshalBinary()
		if err != nil {
			return err
		}
		keyHash := xdr.Hash(sha256.Sum256(keyBytes))
		return putEntry(entries,
			xdr.LedgerKey{Type: xdr.LedgerEntryTypeTtl, Ttl: &xdr.LedgerKeyTtl{KeyHash: keyHash}},
			xdr.LedgerEntry{
				LastModifiedLedgerSeq: xdr.Uint32(localLedgerSequence),
				Data: xdr.LedgerEntryData{Type: xdr.LedgerEntryTypeTtl, Ttl: &xdr.TtlEntry{
					KeyHash: keyHash, LiveUntilLedgerSeq: xdr.Uint32(localLedgerSequence + localEntryTTL),
				}},
			})
	}

	// The invoking account, funded with 10,000 XLM.
	if err := add(
		xdr.LedgerKey{Type: xdr.LedgerEntryTypeAccount, Account: &xdr.LedgerKeyAccount{AccountId: sourceID}},
		xdr.LedgerEntryData{Type: xdr.LedgerEntryTypeAccount, Account: &xdr.AccountEntry{
			AccountId:  sourceID,
			Balance:    100_000_000_000,
			SeqNum:     1,
			Thresholds: xdr.Thresholds{1, 0, 0, 0},
		}}, false); err != nil {
		return nil, err
	}

	// The contract code.
	if err := add(
		xdr.LedgerKey{Type: xdr.LedgerEntryTypeContractCode, ContractCode: &xdr.LedgerKeyContractCode{Hash: codeHash}},
		xdr.LedgerEntryData{Type: xdr.LedgerEntryTypeContractCode, ContractCode: &xdr.ContractCodeEntry{Hash: codeHash, Code: wasm}},
		true); err != nil {
		return nil, err
	}

	// The contract instance, pointing at the code.
	instanceKey := xdr.ScVal{Type: xdr.ScValTypeScvLedgerKeyContractInstance}
	if err := add(
		xdr.LedgerKey{Type: xdr.LedgerEntryTypeContractData, ContractData: &xdr.LedgerKeyContractData{
			Contract: contractAddr, Key: instanceKey, Durability: xdr.ContractDataDurabilityPersistent,
		}},
		xdr.LedgerEntryData{Type: xdr.LedgerEntryTypeContractData, ContractData: &xdr.ContractDataEntry{
			Contract:   contractAddr,
			Key:        instanceKey,
			Durability: xdr.ContractDataDurabilityPersistent,
			Val: xdr.ScVal{Type: xdr.ScValTypeScvContractInstance, Instance: &xdr.ScContractInstance{
				Executable: xdr.ContractExecutable{Type: xdr.ContractExecutableTypeContractExecutableWasm, WasmHash: &codeHash},
			}},
		}}, true); err != nil {
		return nil, err
	}

	// No Soroban footprint is declared, so the simulator does not restrict
	// which entries the call may read or create.
	tx := xdr.Transaction{
		SourceAccount: xdr.MustMuxedAddress(source.Address()),
		Fee:           10_000_000,
		SeqNum:        2,
		Cond:          xdr.Preconditions{Type: xdr.PreconditionTypePrecondNone},
		Memo:          xdr.Memo{Type: xdr.MemoTypeMemoNone},
		Operations: []xdr.Operation{{Body: xdr.OperationBody{
			Type: xdr.OperationTypeInvokeHostFunction,
			InvokeHostFunctionOp: &xdr.InvokeHostFunctionOp{HostFunction: xdr.HostFunction{
				Type: xdr.HostFunctionTypeHostFunctionTypeInvokeContract,
				InvokeContract: &xdr.InvokeContractArgs{
					ContractAddress: contractAddr,
					FunctionName:    xdr.ScSymbol(function),
					Args:            args,
				},
			}},
		}}},
	}
	env := xdr.TransactionEnvelope{Type: xdr.EnvelopeTypeEnvelopeTypeTx, V1: &xdr.TransactionV1Envelope{Tx: tx}}
	envB64, err := xdr.MarshalBase64(env)
	if err != nil {
		return nil, err
	}

	cid, err := strkey.Encode(strkey.VersionByteContract, contractID[:])
	if err != nil {
		return nil, err
	}
	return &localInvocation{
		EnvelopeXdr:    envB64,
		LedgerEntries:  entries,
		LedgerSequence: localLedgerSequence,
		Function:       function,
		ContractID:     cid,
		SourceAccount:  source.Address(),
		Args:           args,
	}, nil
}

func putEntry(m map[string]string, key xdr.LedgerKey, entry xdr.LedgerEntry) error {
	k, err := xdr.MarshalBase64(key)
	if err != nil {
		return err
	}
	v, err := xdr.MarshalBase64(entry)
	if err != nil {
		return err
	}
	m[k] = v
	return nil
}

// localArgs converts the command-line arguments to ScVals using the function's
// declared input types. Without a spec, arguments cannot be typed.
func localArgs(fn *xdr.ScSpecFunctionV0, raw []string, spec *abi.ContractSpec) ([]xdr.ScVal, error) {
	if fn == nil {
		if len(raw) > 0 {
			return nil, fmt.Errorf("the WASM has no contract spec, so --args cannot be typed; call a function that takes no arguments")
		}
		return nil, nil
	}
	if len(raw) != len(fn.Inputs) {
		return nil, fmt.Errorf("%s takes %d argument(s) (%s), got %d", fn.Name, len(fn.Inputs), describeInputs(fn), len(raw))
	}
	out := make([]xdr.ScVal, len(raw))
	for i, in := range fn.Inputs {
		v, err := scValFromString(in.Type, raw[i], spec)
		if err != nil {
			return nil, fmt.Errorf("argument %d (%s: %s): %w", i+1, in.Name, abi.FormatTypeDef(in.Type), err)
		}
		out[i] = v
	}
	return out, nil
}

func describeInputs(fn *xdr.ScSpecFunctionV0) string {
	if len(fn.Inputs) == 0 {
		return "none"
	}
	parts := make([]string, len(fn.Inputs))
	for i, in := range fn.Inputs {
		parts[i] = fmt.Sprintf("%s: %s", in.Name, abi.FormatTypeDef(in.Type))
	}
	return strings.Join(parts, ", ")
}

// scValFromString parses one argument as the given spec type. Vectors take a
// JSON array; options take "null" for none.
func scValFromString(t xdr.ScSpecTypeDef, s string, spec *abi.ContractSpec) (xdr.ScVal, error) { //nolint:gocyclo // one case per spec type
	s = strings.TrimSpace(s)
	switch t.Type {
	case xdr.ScSpecTypeScSpecTypeVoid:
		return xdr.ScVal{Type: xdr.ScValTypeScvVoid}, nil
	case xdr.ScSpecTypeScSpecTypeBool:
		b, err := strconv.ParseBool(s)
		if err != nil {
			return xdr.ScVal{}, fmt.Errorf("want true or false")
		}
		return xdr.ScVal{Type: xdr.ScValTypeScvBool, B: &b}, nil
	case xdr.ScSpecTypeScSpecTypeU32:
		n, err := strconv.ParseUint(s, 10, 32)
		if err != nil {
			return xdr.ScVal{}, fmt.Errorf("want an unsigned 32-bit integer")
		}
		v := xdr.Uint32(n)
		return xdr.ScVal{Type: xdr.ScValTypeScvU32, U32: &v}, nil
	case xdr.ScSpecTypeScSpecTypeI32:
		n, err := strconv.ParseInt(s, 10, 32)
		if err != nil {
			return xdr.ScVal{}, fmt.Errorf("want a signed 32-bit integer")
		}
		v := xdr.Int32(n)
		return xdr.ScVal{Type: xdr.ScValTypeScvI32, I32: &v}, nil
	case xdr.ScSpecTypeScSpecTypeU64, xdr.ScSpecTypeScSpecTypeTimepoint, xdr.ScSpecTypeScSpecTypeDuration:
		n, err := strconv.ParseUint(s, 10, 64)
		if err != nil {
			return xdr.ScVal{}, fmt.Errorf("want an unsigned 64-bit integer")
		}
		switch t.Type {
		case xdr.ScSpecTypeScSpecTypeTimepoint:
			v := xdr.TimePoint(n)
			return xdr.ScVal{Type: xdr.ScValTypeScvTimepoint, Timepoint: &v}, nil
		case xdr.ScSpecTypeScSpecTypeDuration:
			v := xdr.Duration(n)
			return xdr.ScVal{Type: xdr.ScValTypeScvDuration, Duration: &v}, nil
		}
		v := xdr.Uint64(n)
		return xdr.ScVal{Type: xdr.ScValTypeScvU64, U64: &v}, nil
	case xdr.ScSpecTypeScSpecTypeI64:
		n, err := strconv.ParseInt(s, 10, 64)
		if err != nil {
			return xdr.ScVal{}, fmt.Errorf("want a signed 64-bit integer")
		}
		v := xdr.Int64(n)
		return xdr.ScVal{Type: xdr.ScValTypeScvI64, I64: &v}, nil
	case xdr.ScSpecTypeScSpecTypeU128, xdr.ScSpecTypeScSpecTypeI128:
		n, ok := new(big.Int).SetString(s, 10)
		if !ok {
			return xdr.ScVal{}, fmt.Errorf("want a whole number")
		}
		signed := t.Type == xdr.ScSpecTypeScSpecTypeI128
		hi, lo, err := split128(n, signed)
		if err != nil {
			return xdr.ScVal{}, err
		}
		if signed {
			return xdr.ScVal{Type: xdr.ScValTypeScvI128, I128: &xdr.Int128Parts{Hi: xdr.Int64(int64(hi)), Lo: xdr.Uint64(lo)}}, nil
		}
		return xdr.ScVal{Type: xdr.ScValTypeScvU128, U128: &xdr.UInt128Parts{Hi: xdr.Uint64(hi), Lo: xdr.Uint64(lo)}}, nil
	case xdr.ScSpecTypeScSpecTypeSymbol:
		v := xdr.ScSymbol(s)
		return xdr.ScVal{Type: xdr.ScValTypeScvSymbol, Sym: &v}, nil
	case xdr.ScSpecTypeScSpecTypeString:
		v := xdr.ScString(s)
		return xdr.ScVal{Type: xdr.ScValTypeScvString, Str: &v}, nil
	case xdr.ScSpecTypeScSpecTypeBytes, xdr.ScSpecTypeScSpecTypeBytesN:
		b, err := hex.DecodeString(strings.TrimPrefix(s, "0x"))
		if err != nil {
			return xdr.ScVal{}, fmt.Errorf("want hex bytes")
		}
		if t.BytesN != nil && uint32(len(b)) != uint32(t.BytesN.N) {
			return xdr.ScVal{}, fmt.Errorf("want exactly %d bytes, got %d", t.BytesN.N, len(b))
		}
		v := xdr.ScBytes(b)
		return xdr.ScVal{Type: xdr.ScValTypeScvBytes, Bytes: &v}, nil
	case xdr.ScSpecTypeScSpecTypeAddress, xdr.ScSpecTypeScSpecTypeMuxedAddress:
		addr, err := parseScAddress(s)
		if err != nil {
			return xdr.ScVal{}, err
		}
		return xdr.ScVal{Type: xdr.ScValTypeScvAddress, Address: &addr}, nil
	case xdr.ScSpecTypeScSpecTypeOption:
		if s == "" || s == "null" || s == "none" {
			return xdr.ScVal{Type: xdr.ScValTypeScvVoid}, nil
		}
		return scValFromString(t.Option.ValueType, s, spec)
	case xdr.ScSpecTypeScSpecTypeVec:
		var items []json.RawMessage
		if err := json.Unmarshal([]byte(s), &items); err != nil {
			return xdr.ScVal{}, fmt.Errorf("want a JSON array, for example [1,2,3]")
		}
		vec := make(xdr.ScVec, len(items))
		for i, raw := range items {
			item := string(raw)
			var str string
			if json.Unmarshal(raw, &str) == nil {
				item = str
			}
			v, err := scValFromString(t.Vec.ElementType, item, spec)
			if err != nil {
				return xdr.ScVal{}, fmt.Errorf("element %d: %w", i, err)
			}
			vec[i] = v
		}
		p := &vec
		return xdr.ScVal{Type: xdr.ScValTypeScvVec, Vec: &p}, nil
	case xdr.ScSpecTypeScSpecTypeUdt:
		if t.Udt != nil && spec != nil {
			for _, e := range spec.Enums {
				if string(e.Name) == string(t.Udt.Name) {
					return enumValue(e, s)
				}
			}
		}
	}
	return xdr.ScVal{}, fmt.Errorf("arguments of type %s are not supported on the command line yet", abi.FormatTypeDef(t))
}

// enumValue accepts an integer enum by case name or value.
func enumValue(e xdr.ScSpecUdtEnumV0, s string) (xdr.ScVal, error) {
	for _, c := range e.Cases {
		if string(c.Name) == s || strconv.FormatUint(uint64(c.Value), 10) == s {
			v := c.Value
			return xdr.ScVal{Type: xdr.ScValTypeScvU32, U32: &v}, nil
		}
	}
	return xdr.ScVal{}, fmt.Errorf("not a case of %s", e.Name)
}

func parseScAddress(s string) (xdr.ScAddress, error) {
	switch {
	case strings.HasPrefix(s, "G"):
		id, err := xdr.AddressToAccountId(s)
		if err != nil {
			return xdr.ScAddress{}, fmt.Errorf("invalid account address")
		}
		return xdr.ScAddress{Type: xdr.ScAddressTypeScAddressTypeAccount, AccountId: &id}, nil
	case strings.HasPrefix(s, "C"):
		raw, err := strkey.Decode(strkey.VersionByteContract, s)
		if err != nil {
			return xdr.ScAddress{}, fmt.Errorf("invalid contract address")
		}
		var id xdr.ContractId
		copy(id[:], raw)
		return xdr.ScAddress{Type: xdr.ScAddressTypeScAddressTypeContract, ContractId: &id}, nil
	}
	return xdr.ScAddress{}, fmt.Errorf("want a G... account or C... contract address")
}

// split128 returns the high and low 64-bit halves of n in two's complement.
func split128(n *big.Int, signed bool) (uint64, uint64, error) {
	minV, maxV := new(big.Int), new(big.Int).Lsh(big.NewInt(1), 128)
	maxV.Sub(maxV, big.NewInt(1))
	if signed {
		maxV = new(big.Int).Sub(new(big.Int).Lsh(big.NewInt(1), 127), big.NewInt(1))
		minV = new(big.Int).Neg(new(big.Int).Lsh(big.NewInt(1), 127))
	}
	if n.Cmp(minV) < 0 || n.Cmp(maxV) > 0 {
		return 0, 0, fmt.Errorf("out of range")
	}
	v := new(big.Int).Set(n)
	if v.Sign() < 0 {
		v.Add(v, new(big.Int).Lsh(big.NewInt(1), 128))
	}
	mask := new(big.Int).SetUint64(^uint64(0))
	lo := new(big.Int).And(v, mask).Uint64()
	hi := new(big.Int).Rsh(v, 64).Uint64()
	return hi, lo, nil
}

// summary describes the invocation for the console.
func (l *localInvocation) summary() string {
	return fmt.Sprintf("%s on %s", l.Function, l.ContractID)
}

// localFailureMessage pulls the host's own message (error plus event log)
// out of a simulator execution error, which otherwise arrives wrapped and
// repeated. It returns "" when the error carries no host message.
func localFailureMessage(err error) string {
	s := err.Error()
	i := strings.Index(s, `{"error_type"`)
	if i < 0 {
		return ""
	}
	var payload struct {
		Message string `json:"message"`
	}
	if json.NewDecoder(strings.NewReader(s[i:])).Decode(&payload) != nil {
		return ""
	}
	return strings.TrimSpace(payload.Message)
}
