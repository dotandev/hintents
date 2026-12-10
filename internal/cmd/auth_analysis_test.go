// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package cmd

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/dotandev/hintents/internal/authtrace"
	"github.com/stellar/go-stellar-sdk/keypair"
	"github.com/stellar/go-stellar-sdk/network"
	"github.com/stellar/go-stellar-sdk/txnbuild"
	"github.com/stellar/go-stellar-sdk/xdr"
)

// fakeLedger serves account entries for analyzeAuth.
type fakeLedger map[string]xdr.AccountEntry

func (f fakeLedger) fetch(_ context.Context, keys []string) (map[string]string, error) {
	out := map[string]string{}
	for _, k := range keys {
		var key xdr.LedgerKey
		if err := xdr.SafeUnmarshalBase64(k, &key); err != nil {
			return nil, err
		}
		acc, ok := f[key.Account.AccountId.Address()]
		if !ok {
			continue
		}
		entry := xdr.LedgerEntry{Data: xdr.LedgerEntryData{Type: xdr.LedgerEntryTypeAccount, Account: &acc}}
		v, err := xdr.MarshalBase64(entry)
		if err != nil {
			return nil, err
		}
		out[k] = v
	}
	return out, nil
}

func accountEntry(t *testing.T, kp *keypair.Full, master, low, med, high byte, signers ...xdr.Signer) xdr.AccountEntry {
	t.Helper()
	var id xdr.AccountId
	if err := id.SetAddress(kp.Address()); err != nil {
		t.Fatal(err)
	}
	return xdr.AccountEntry{
		AccountId:  id,
		Balance:    1_000_0000000,
		Thresholds: xdr.Thresholds{master, low, med, high},
		Signers:    signers,
	}
}

func ed25519Signer(t *testing.T, kp *keypair.Full, weight uint32) xdr.Signer {
	t.Helper()
	var key xdr.SignerKey
	if err := key.SetAddress(kp.Address()); err != nil {
		t.Fatal(err)
	}
	return xdr.Signer{Key: key, Weight: xdr.Uint32(weight)}
}

func buildTx(t *testing.T, source *keypair.Full, ops []txnbuild.Operation, signers ...*keypair.Full) *txnbuild.Transaction {
	t.Helper()
	acct := txnbuild.NewSimpleAccount(source.Address(), 100)
	tx, err := txnbuild.NewTransaction(txnbuild.TransactionParams{
		SourceAccount:        &acct,
		IncrementSequenceNum: true,
		Operations:           ops,
		BaseFee:              txnbuild.MinBaseFee,
		Preconditions:        txnbuild.Preconditions{TimeBounds: txnbuild.NewInfiniteTimeout()},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(signers) > 0 {
		tx, err = tx.Sign(network.TestNetworkPassphrase, signers...)
		if err != nil {
			t.Fatal(err)
		}
	}
	return tx
}

func payment(to string) []txnbuild.Operation {
	return []txnbuild.Operation{&txnbuild.Payment{Destination: to, Amount: "1", Asset: txnbuild.NativeAsset{}}}
}

func run(t *testing.T, ledger fakeLedger, tx *txnbuild.Transaction) *authtrace.AuthTrace {
	t.Helper()
	env, err := tx.Base64()
	if err != nil {
		t.Fatal(err)
	}
	trace, err := analyzeAuth(context.Background(), ledger.fetch, env, "", network.TestNetworkPassphrase,
		authtrace.NewTracker(authtrace.Config{MaxEventDepth: 1000}))
	if err != nil {
		t.Fatal(err)
	}
	return trace
}

func TestAnalyzeAuthMultisigShortOfThreshold(t *testing.T) {
	source, cosigner, third := keypair.MustRandom(), keypair.MustRandom(), keypair.MustRandom()
	dest := keypair.MustRandom()
	ledger := fakeLedger{
		// 2-of-3 for payments: master 1, two co-signers of weight 1, medium 2.
		source.Address(): accountEntry(t, source, 1, 1, 2, 3, ed25519Signer(t, cosigner, 1), ed25519Signer(t, third, 1)),
	}

	trace := run(t, ledger, buildTx(t, source, payment(dest.Address()), source))

	if trace.Success {
		t.Fatal("one of two required signatures should fail")
	}
	if trace.ValidSignatures != 1 {
		t.Fatalf("valid signatures = %d, want 1", trace.ValidSignatures)
	}
	if trace.SignerCount != 3 || trace.Thresholds.MediumThreshold != 2 {
		t.Fatalf("source account context not filled: %+v", trace)
	}
	if len(trace.Failures) != 1 {
		t.Fatalf("failures = %d, want 1", len(trace.Failures))
	}
	f := trace.Failures[0]
	if f.RequiredWeight != 2 || f.CollectedWeight != 1 || f.MissingWeight != 1 {
		t.Fatalf("failure weights = %+v", f)
	}
	missing := map[string]bool{}
	for _, s := range f.FailedSigners {
		missing[s.SignerKey] = true
	}
	if !missing[cosigner.Address()] || !missing[third.Address()] || missing[source.Address()] {
		t.Fatalf("missing signers = %v", missing)
	}
}

func TestAnalyzeAuthMultisigMet(t *testing.T) {
	source, cosigner := keypair.MustRandom(), keypair.MustRandom()
	ledger := fakeLedger{
		source.Address(): accountEntry(t, source, 1, 1, 2, 3, ed25519Signer(t, cosigner, 1)),
	}

	trace := run(t, ledger, buildTx(t, source, payment(keypair.MustRandom().Address()), source, cosigner))

	if !trace.Success || len(trace.Failures) != 0 {
		t.Fatalf("expected success, got %+v", trace.Failures)
	}
	if trace.ValidSignatures != 2 {
		t.Fatalf("valid signatures = %d, want 2", trace.ValidSignatures)
	}
}

func TestAnalyzeAuthSetOptionsNeedsHighThreshold(t *testing.T) {
	source, cosigner := keypair.MustRandom(), keypair.MustRandom()
	ledger := fakeLedger{
		// Medium 2 would pass with both keys, but changing a signer needs high (3).
		source.Address(): accountEntry(t, source, 1, 1, 2, 3, ed25519Signer(t, cosigner, 1)),
	}
	newSigner := keypair.MustRandom()
	ops := []txnbuild.Operation{&txnbuild.SetOptions{Signer: &txnbuild.Signer{Address: newSigner.Address(), Weight: 1}}}

	trace := run(t, ledger, buildTx(t, source, ops, source, cosigner))

	if trace.Success || len(trace.Failures) != 1 || trace.Failures[0].RequiredWeight != 3 {
		t.Fatalf("expected high-threshold failure, got %+v", trace.Failures)
	}
}

func TestAnalyzeAuthIgnoresSignatureFromWrongKey(t *testing.T) {
	source, stranger := keypair.MustRandom(), keypair.MustRandom()
	ledger := fakeLedger{source.Address(): accountEntry(t, source, 1, 0, 0, 0)}

	trace := run(t, ledger, buildTx(t, source, payment(keypair.MustRandom().Address()), stranger))

	if trace.Success {
		t.Fatal("a signature from a non-signer must not authorize the account")
	}
}

func TestAnalyzeAuthPreAuthorizedSigner(t *testing.T) {
	source := keypair.MustRandom()
	tx := buildTx(t, source, payment(keypair.MustRandom().Address()))
	h, err := tx.Hash(network.TestNetworkPassphrase)
	if err != nil {
		t.Fatal(err)
	}
	var key xdr.SignerKey
	key.Type = xdr.SignerKeyTypeSignerKeyTypePreAuthTx
	preAuth := xdr.Uint256(h)
	key.PreAuthTx = &preAuth

	ledger := fakeLedger{
		// Master key disabled; only the pre-authorized hash can sign.
		source.Address(): accountEntry(t, source, 0, 1, 1, 1, xdr.Signer{Key: key, Weight: 1}),
	}

	trace := run(t, ledger, tx)
	if !trace.Success {
		t.Fatalf("pre-authorized transaction should pass: %+v", trace.Failures)
	}
}

func TestAnalyzeAuthMissingAccount(t *testing.T) {
	source := keypair.MustRandom()
	trace := run(t, fakeLedger{}, buildTx(t, source, payment(keypair.MustRandom().Address()), source))

	found := false
	for _, e := range trace.AuthEvents {
		if e.EventType == "account_lookup" && e.Status == "not_found" && e.AccountID == source.Address() {
			found = true
		}
	}
	if !found {
		t.Fatalf("expected an account_lookup not_found event, got %+v", trace.AuthEvents)
	}
}

func TestAnalyzeAuthJSONIsStable(t *testing.T) {
	source := keypair.MustRandom()
	ledger := fakeLedger{source.Address(): accountEntry(t, source, 1, 0, 0, 0)}
	trace := run(t, ledger, buildTx(t, source, payment(keypair.MustRandom().Address()), source))

	out, err := authtrace.NewDetailedReporter(trace).GenerateJSONString()
	if err != nil {
		t.Fatal(err)
	}
	var decoded map[string]any
	if err := json.Unmarshal([]byte(out), &decoded); err != nil {
		t.Fatalf("reporter JSON does not parse: %v", err)
	}
	if !strings.Contains(out, source.Address()) {
		t.Fatal("JSON should name the source account")
	}
}
