// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package rpc

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stellar/go-stellar-sdk/xdr"
)

func TestDeriveBasePRNGSeed(t *testing.T) {
	// Known vector matching stellar-core's sha256(tx_set_hash || be32(tx_index)).
	var txSetHash [32]byte
	rawSetHash, err := hex.DecodeString("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")
	if err != nil {
		t.Fatalf("decode fixture tx_set_hash: %v", err)
	}
	copy(txSetHash[:], rawSetHash)

	const txIndex uint32 = 3
	var expectedInput [36]byte
	copy(expectedInput[:32], txSetHash[:])
	binary.BigEndian.PutUint32(expectedInput[32:], txIndex)
	expectedSum := sha256.Sum256(expectedInput[:])
	expectedHex := hex.EncodeToString(expectedSum[:])

	got := DeriveBasePRNGSeed(txSetHash, txIndex)
	if got != expectedHex {
		t.Fatalf("DeriveBasePRNGSeed = %s, want %s", got, expectedHex)
	}

	// Different tx_index must produce a different seed.
	if other := DeriveBasePRNGSeed(txSetHash, 0); other == got {
		t.Fatalf("expected different seed for tx_index 0 vs %d", txIndex)
	}
}

func TestExtractBasePRNGSeedFromLedgerCloseMeta(t *testing.T) {
	var txSetHash xdr.Hash
	for i := range txSetHash {
		txSetHash[i] = byte(0xa0 + i)
	}

	var txHash0, txHash1 xdr.Hash
	for i := range txHash0 {
		txHash0[i] = byte(0x10 + i)
		txHash1[i] = byte(0x50 + i)
	}

	lcm := xdr.LedgerCloseMeta{
		V: 1,
		V1: &xdr.LedgerCloseMetaV1{
			LedgerHeader: xdr.LedgerHeaderHistoryEntry{
				Header: xdr.LedgerHeader{
					LedgerSeq: 123456,
					ScpValue: xdr.StellarValue{
						TxSetHash: txSetHash,
					},
				},
			},
			TxProcessing: []xdr.TransactionResultMeta{
				{Result: xdr.TransactionResultPair{TransactionHash: txHash0}},
				{Result: xdr.TransactionResultPair{TransactionHash: txHash1}},
			},
		},
	}

	raw, err := lcm.MarshalBinary()
	if err != nil {
		t.Fatalf("marshal LedgerCloseMeta: %v", err)
	}
	lcmB64 := base64.StdEncoding.EncodeToString(raw)

	got, err := ExtractBasePRNGSeedFromLedgerCloseMeta(lcmB64, hex.EncodeToString(txHash1[:]))
	if err != nil {
		t.Fatalf("ExtractBasePRNGSeedFromLedgerCloseMeta failed: %v", err)
	}
	want := DeriveBasePRNGSeed(txSetHash, 1)
	if got != want {
		t.Fatalf("got seed %s, want %s", got, want)
	}

	// Unknown transaction hash must return an error.
	var missingHash [32]byte
	if _, err := ExtractBasePRNGSeedFromLedgerCloseMeta(lcmB64, hex.EncodeToString(missingHash[:])); err == nil {
		t.Fatal("expected error for missing transaction hash, got nil")
	}
}

func TestDeriveReplayPRNGSeedRPC(t *testing.T) {
	var txSetHash xdr.Hash
	for i := range txSetHash {
		txSetHash[i] = byte(0x22 + i)
	}
	var targetHash xdr.Hash
	for i := range targetHash {
		targetHash[i] = byte(0x77 + i)
	}

	lcm := xdr.LedgerCloseMeta{
		V: 1,
		V1: &xdr.LedgerCloseMetaV1{
			LedgerHeader: xdr.LedgerHeaderHistoryEntry{
				Header: xdr.LedgerHeader{
					LedgerSeq: 500000,
					ScpValue: xdr.StellarValue{
						TxSetHash: txSetHash,
					},
				},
			},
			TxProcessing: []xdr.TransactionResultMeta{
				{Result: xdr.TransactionResultPair{TransactionHash: targetHash}},
			},
		},
	}
	raw, err := lcm.MarshalBinary()
	if err != nil {
		t.Fatalf("marshal LedgerCloseMeta: %v", err)
	}
	lcmB64 := base64.StdEncoding.EncodeToString(raw)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req map[string]any
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Errorf("decode request: %v", err)
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		if req["method"] != "getLedgers" {
			t.Errorf("unexpected method %v", req["method"])
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"jsonrpc": "2.0",
			"id":      1,
			"result": map[string]any{
				"ledgers": []map[string]any{
					{
						"sequence":    500000,
						"metadataXdr": lcmB64,
					},
				},
			},
		})
	}))
	defer srv.Close()

	client := &Client{
		SorobanURL: srv.URL,
		httpClient: srv.Client(),
	}

	got, err := client.DeriveReplayPRNGSeed(context.Background(), 500000, hex.EncodeToString(targetHash[:]))
	if err != nil {
		t.Fatalf("DeriveReplayPRNGSeed failed: %v", err)
	}
	want := DeriveBasePRNGSeed(txSetHash, 0)
	if got != want {
		t.Fatalf("got seed %s, want %s", got, want)
	}
}
