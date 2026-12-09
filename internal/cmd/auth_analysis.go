// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package cmd

import (
	"bytes"
	"context"
	"crypto/sha256"
	"fmt"
	"sort"

	"github.com/dotandev/hintents/internal/authtrace"
	"github.com/stellar/go-stellar-sdk/keypair"
	"github.com/stellar/go-stellar-sdk/network"
	"github.com/stellar/go-stellar-sdk/xdr"
)

// ledgerFetcher loads ledger entries by base64 LedgerKey and returns base64
// LedgerEntry values keyed the same way (rpc.Client.GetLedgerEntries).
type ledgerFetcher func(ctx context.Context, keys []string) (map[string]string, error)

// thresholdLevel is which of an account's three thresholds an operation needs.
type thresholdLevel int

const (
	levelLow thresholdLevel = iota
	levelMedium
	levelHigh
)

func (l thresholdLevel) String() string {
	switch l {
	case levelLow:
		return "low"
	case levelHigh:
		return "high"
	default:
		return "medium"
	}
}

// operationLevel returns the threshold an operation requires from its source
// account, per the Stellar protocol's operation threshold table.
func operationLevel(op xdr.Operation) thresholdLevel {
	switch op.Body.Type {
	case xdr.OperationTypeAllowTrust,
		xdr.OperationTypeSetTrustLineFlags,
		xdr.OperationTypeBumpSequence,
		xdr.OperationTypeClaimClaimableBalance,
		xdr.OperationTypeInflation,
		xdr.OperationTypeExtendFootprintTtl,
		xdr.OperationTypeRestoreFootprint:
		return levelLow
	case xdr.OperationTypeAccountMerge:
		return levelHigh
	case xdr.OperationTypeSetOptions:
		o := op.Body.MustSetOptionsOp()
		if o.MasterWeight != nil || o.LowThreshold != nil || o.MedThreshold != nil ||
			o.HighThreshold != nil || o.Signer != nil {
			return levelHigh
		}
		return levelMedium
	default:
		return levelMedium
	}
}

// signedTx is one signed layer of an envelope: the hash its signatures cover,
// the signatures, and the accounts that must authorize it at which level.
type signedTx struct {
	label      string
	hash       [32]byte
	signatures []xdr.DecoratedSignature
	required   map[string]thresholdLevel
}

// signedLayers splits an envelope into the transactions whose signatures are
// checked: the transaction itself, and for a fee bump also the outer layer,
// which only its fee source signs.
func signedLayers(env xdr.TransactionEnvelope, passphrase string) ([]signedTx, error) {
	require := func(m map[string]thresholdLevel, account string, level thresholdLevel) {
		if cur, ok := m[account]; !ok || level > cur {
			m[account] = level
		}
	}

	var layers []signedTx
	var inner signedTx
	inner.label = "transaction"
	inner.required = map[string]thresholdLevel{}

	switch env.Type {
	case xdr.EnvelopeTypeEnvelopeTypeTxFeeBump:
		fb := env.MustFeeBump()
		innerEnv := fb.Tx.InnerTx.MustV1()
		h, err := network.HashTransaction(innerEnv.Tx, passphrase)
		if err != nil {
			return nil, err
		}
		inner.hash = h
		inner.signatures = innerEnv.Signatures

		outerHash, err := network.HashFeeBumpTransaction(fb.Tx, passphrase)
		if err != nil {
			return nil, err
		}
		outer := signedTx{
			label:      "fee bump",
			hash:       outerHash,
			signatures: fb.Signatures,
			required:   map[string]thresholdLevel{},
		}
		require(outer.required, fb.Tx.FeeSource.ToAccountId().Address(), levelLow)
		layers = append(layers, outer)
	default:
		h, err := network.HashTransactionInEnvelope(env, passphrase)
		if err != nil {
			return nil, err
		}
		inner.hash = h
		inner.signatures = env.Signatures()
	}

	source := env.SourceAccount().ToAccountId().Address()
	// The source pays the fee and consumes the sequence number: low threshold.
	require(inner.required, source, levelLow)
	for _, op := range env.Operations() {
		account := source
		if op.SourceAccount != nil {
			account = op.SourceAccount.ToAccountId().Address()
		}
		require(inner.required, account, operationLevel(op))
	}

	return append([]signedTx{inner}, layers...), nil
}

// accountState is the part of an account entry that authorization reads.
type accountState struct {
	thresholds authtrace.ThresholdConfig
	signers    []authtrace.SignerInfo
}

func accountLedgerKey(address string) (string, error) {
	var id xdr.AccountId
	if err := id.SetAddress(address); err != nil {
		return "", err
	}
	key := xdr.LedgerKey{
		Type:    xdr.LedgerEntryTypeAccount,
		Account: &xdr.LedgerKeyAccount{AccountId: id},
	}
	return xdr.MarshalBase64(key)
}

func loadAccounts(ctx context.Context, fetch ledgerFetcher, addresses []string) (map[string]accountState, error) {
	keys := make([]string, 0, len(addresses))
	byKey := map[string]string{}
	for _, a := range addresses {
		k, err := accountLedgerKey(a)
		if err != nil {
			return nil, fmt.Errorf("account %s: %w", a, err)
		}
		keys = append(keys, k)
		byKey[k] = a
	}

	entries, err := fetch(ctx, keys)
	if err != nil {
		return nil, err
	}

	out := map[string]accountState{}
	for k, val := range entries {
		address, ok := byKey[k]
		if !ok {
			continue
		}
		var entry xdr.LedgerEntry
		if err := xdr.SafeUnmarshalBase64(val, &entry); err != nil {
			return nil, fmt.Errorf("decoding account %s: %w", address, err)
		}
		acc, ok := entry.Data.GetAccount()
		if !ok {
			continue
		}
		state := accountState{
			thresholds: authtrace.ThresholdConfig{
				LowThreshold:    uint32(acc.Thresholds[1]),
				MediumThreshold: uint32(acc.Thresholds[2]),
				HighThreshold:   uint32(acc.Thresholds[3]),
			},
		}
		if master := uint32(acc.Thresholds[0]); master > 0 {
			state.signers = append(state.signers, authtrace.SignerInfo{
				AccountID:  address,
				SignerKey:  address,
				SignerType: authtrace.Ed25519,
				Weight:     master,
			})
		}
		for _, s := range acc.Signers {
			key, err := s.Key.GetAddress()
			if err != nil {
				continue
			}
			typ := authtrace.Ed25519
			switch s.Key.Type {
			case xdr.SignerKeyTypeSignerKeyTypePreAuthTx:
				typ = authtrace.PreAuthorized
			case xdr.SignerKeyTypeSignerKeyTypeHashX:
				typ = authtrace.SignatureType("hash_x")
			case xdr.SignerKeyTypeSignerKeyTypeEd25519SignedPayload:
				typ = authtrace.SignatureType("ed25519_signed_payload")
			}
			state.signers = append(state.signers, authtrace.SignerInfo{
				AccountID:  address,
				SignerKey:  key,
				SignerType: typ,
				Weight:     uint32(s.Weight),
			})
		}
		out[address] = state
	}
	return out, nil
}

// signerSigned reports whether signer authorized a transaction with hash h,
// either through one of sigs or, for a pre-authorized transaction signer, by
// the hash itself.
func signerSigned(signer authtrace.SignerInfo, h [32]byte, sigs []xdr.DecoratedSignature) bool {
	var key xdr.SignerKey
	if err := key.SetAddress(signer.SignerKey); err != nil {
		return false
	}
	switch key.Type {
	case xdr.SignerKeyTypeSignerKeyTypeEd25519:
		kp, err := keypair.ParseAddress(signer.SignerKey)
		if err != nil {
			return false
		}
		hint := kp.Hint()
		for _, s := range sigs {
			if !bytes.Equal(s.Hint[:], hint[:]) {
				continue
			}
			if kp.Verify(h[:], s.Signature) == nil {
				return true
			}
		}
	case xdr.SignerKeyTypeSignerKeyTypePreAuthTx:
		return bytes.Equal(key.PreAuthTx[:], h[:])
	case xdr.SignerKeyTypeSignerKeyTypeHashX:
		for _, s := range sigs {
			sum := sha256.Sum256(s.Signature)
			if bytes.Equal(sum[:], key.HashX[:]) {
				return true
			}
		}
	}
	return false
}

func levelThreshold(t authtrace.ThresholdConfig, l thresholdLevel) uint32 {
	switch l {
	case levelLow:
		return t.LowThreshold
	case levelHigh:
		return t.HighThreshold
	default:
		return t.MediumThreshold
	}
}

// analyzeAuth checks every signature requirement of envelope against the
// signers and thresholds the accounts hold now, records the results in
// tracker, and returns the resulting trace.
//
// Account state is read at the current ledger, not at the ledger the
// transaction ran in, so a signer change since then shows up here.
func analyzeAuth(ctx context.Context, fetch ledgerFetcher, envelopeB64, resultB64, passphrase string, tracker *authtrace.Tracker) (*authtrace.AuthTrace, error) {
	var env xdr.TransactionEnvelope
	if err := xdr.SafeUnmarshalBase64(envelopeB64, &env); err != nil {
		return nil, fmt.Errorf("decoding transaction envelope: %w", err)
	}

	layers, err := signedLayers(env, passphrase)
	if err != nil {
		return nil, fmt.Errorf("hashing transaction: %w", err)
	}

	addressSet := map[string]bool{}
	for _, l := range layers {
		for a := range l.required {
			addressSet[a] = true
		}
	}
	addresses := make([]string, 0, len(addressSet))
	for a := range addressSet {
		addresses = append(addresses, a)
	}
	sort.Strings(addresses)

	accounts, err := loadAccounts(ctx, fetch, addresses)
	if err != nil {
		return nil, fmt.Errorf("loading account signers: %w", err)
	}

	if resultB64 != "" {
		var result xdr.TransactionResult
		if err := xdr.SafeUnmarshalBase64(resultB64, &result); err == nil {
			tracker.RecordEvent(authtrace.AuthEvent{
				EventType: "transaction_result",
				Status:    result.Result.Code.String(),
			})
		}
	}

	missingBy := map[string][]authtrace.SignerInfo{}
	source := env.SourceAccount().ToAccountId().Address()

	for _, layer := range layers {
		accountsInLayer := make([]string, 0, len(layer.required))
		for a := range layer.required {
			accountsInLayer = append(accountsInLayer, a)
		}
		sort.Strings(accountsInLayer)

		for _, address := range accountsInLayer {
			level := layer.required[address]
			state, ok := accounts[address]
			if !ok {
				tracker.RecordEvent(authtrace.AuthEvent{
					EventType:   "account_lookup",
					AccountID:   address,
					Status:      "not_found",
					Details:     "account does not exist on this network now (merged, or never created)",
					ErrorReason: authtrace.ReasonUnknown,
				})
				continue
			}

			tracker.InitializeAccountContext(address, state.signers, state.thresholds)
			var collected uint32
			for _, signer := range state.signers {
				if signerSigned(signer, layer.hash, layer.signatures) {
					tracker.RecordSignatureVerification(address, signer.SignerKey, signer.SignerType, true, signer.Weight)
					collected += signer.Weight
					continue
				}
				missingBy[address] = append(missingBy[address], signer)
				tracker.RecordEvent(authtrace.AuthEvent{
					EventType:     "signature_verification",
					AccountID:     address,
					SignerKey:     signer.SignerKey,
					SignatureType: signer.SignerType,
					Weight:        signer.Weight,
					Status:        "missing",
					Details:       fmt.Sprintf("no matching signature on the %s", layer.label),
					ErrorReason:   authtrace.ReasonMissingSignature,
				})
			}
			if collected > 255 {
				collected = 255 // weights saturate at a byte
			}

			required := levelThreshold(state.thresholds, level)
			// A threshold of 0 still needs one valid signature.
			passed := collected > 0 && collected >= required
			tracker.RecordEvent(authtrace.AuthEvent{
				EventType: "threshold_requirement",
				AccountID: address,
				Status:    level.String(),
				Details:   fmt.Sprintf("%s threshold %d, signed weight %d (%s)", level, required, collected, layer.label),
			})
			if passed {
				tracker.RecordThresholdCheck(address, required, collected, true)
			} else {
				need := required
				if need == 0 {
					need = 1
				}
				tracker.RecordThresholdCheck(address, need, collected, false)
			}
		}
	}

	recordSorobanAuth(env, tracker)

	trace := tracker.GenerateTrace()
	trace.AccountID = source
	if state, ok := accounts[source]; ok {
		trace.SignerCount = uint32(len(state.signers))
		trace.Thresholds = state.thresholds
		for _, s := range state.signers {
			trace.SignatureWeights = append(trace.SignatureWeights, authtrace.KeyWeight{
				PublicKey: s.SignerKey,
				Weight:    s.Weight,
				Type:      s.SignerType,
			})
		}
	}
	for i := range trace.Failures {
		if m := missingBy[trace.Failures[i].AccountID]; len(m) > 0 {
			trace.Failures[i].FailedSigners = m
		}
	}
	return trace, nil
}

// recordSorobanAuth lists the Soroban authorization entries a transaction
// carries: which address authorized which contract call, and how.
func recordSorobanAuth(env xdr.TransactionEnvelope, tracker *authtrace.Tracker) {
	for _, op := range env.Operations() {
		ihf, ok := op.Body.GetInvokeHostFunctionOp()
		if !ok {
			continue
		}
		for _, entry := range ihf.Auth {
			call := describeInvocation(entry.RootInvocation)
			switch entry.Credentials.Type {
			case xdr.SorobanCredentialsTypeSorobanCredentialsSourceAccount:
				tracker.RecordEvent(authtrace.AuthEvent{
					EventType: "soroban_auth_entry",
					Status:    "source_account",
					Details:   call + " authorized by the transaction source's signature",
				})
			case xdr.SorobanCredentialsTypeSorobanCredentialsAddress:
				c := entry.Credentials.MustAddress()
				addr, _ := c.Address.String()
				tracker.RecordEvent(authtrace.AuthEvent{
					EventType: "soroban_auth_entry",
					Address:   addr,
					Status:    "address",
					Details: fmt.Sprintf("%s signed by %s, nonce %d, valid until ledger %d",
						call, addr, c.Nonce, c.SignatureExpirationLedger),
				})
			default:
				tracker.RecordEvent(authtrace.AuthEvent{
					EventType: "soroban_auth_entry",
					Status:    entry.Credentials.Type.String(),
					Details:   call,
				})
			}
		}
	}
}

func describeInvocation(inv xdr.SorobanAuthorizedInvocation) string {
	fn := inv.Function
	switch fn.Type {
	case xdr.SorobanAuthorizedFunctionTypeSorobanAuthorizedFunctionTypeContractFn:
		args := fn.MustContractFn()
		contract, _ := args.ContractAddress.String()
		return fmt.Sprintf("%s.%s()", contract, string(args.FunctionName))
	default:
		return fn.Type.String()
	}
}
