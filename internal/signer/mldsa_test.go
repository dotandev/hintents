// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package signer

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"testing"

	"github.com/cloudflare/circl/sign/mldsa/mldsa65"
)

func TestMLDSASignVerifyRoundTrip(t *testing.T) {
	seed, err := GenerateMLDSASeed()
	if err != nil {
		t.Fatal(err)
	}
	s, err := NewMLDSASignerFromSeed(seed)
	if err != nil {
		t.Fatal(err)
	}
	if s.Algorithm() != AlgorithmMLDSA65 {
		t.Fatalf("Algorithm() = %q", s.Algorithm())
	}

	digest := sha256.Sum256([]byte(`{"payload":"audit"}`))
	sig, err := s.Sign(digest[:])
	if err != nil {
		t.Fatal(err)
	}
	if len(sig) != mldsa65.SignatureSize {
		t.Fatalf("signature is %d bytes, want %d", len(sig), mldsa65.SignatureSize)
	}
	pub, _ := s.PublicKey()

	ok, err := VerifyMLDSA65(pub, digest[:], sig)
	if err != nil || !ok {
		t.Fatalf("valid signature rejected: ok=%v err=%v", ok, err)
	}

	tampered := append([]byte(nil), digest[:]...)
	tampered[0] ^= 1
	if ok, _ := VerifyMLDSA65(pub, tampered, sig); ok {
		t.Fatal("signature verified over tampered data")
	}

	badSig := append([]byte(nil), sig...)
	badSig[10] ^= 1
	if ok, _ := VerifyMLDSA65(pub, digest[:], badSig); ok {
		t.Fatal("tampered signature verified")
	}
}

func TestMLDSAContextSeparation(t *testing.T) {
	seed := bytes.Repeat([]byte{7}, MLDSASeedSize)
	s, _ := NewMLDSASignerFromSeed(seed)
	msg := []byte("message")
	sig, _ := s.Sign(msg)

	var pk mldsa65.PublicKey
	pubBytes, _ := s.PublicKey()
	if err := pk.UnmarshalBinary(pubBytes); err != nil {
		t.Fatal(err)
	}
	if mldsa65.Verify(&pk, msg, nil, sig) {
		t.Fatal("signature verified without erst's context string")
	}
	if mldsa65.Verify(&pk, msg, []byte("other-protocol"), sig) {
		t.Fatal("signature verified under a foreign context string")
	}
}

func TestMLDSADeterministicKeyFromSeed(t *testing.T) {
	seed := bytes.Repeat([]byte{0x42}, MLDSASeedSize)
	a, _ := NewMLDSASignerFromSeed(seed)
	b, err := NewMLDSASignerFromHex(hex.EncodeToString(seed))
	if err != nil {
		t.Fatal(err)
	}
	pa, _ := a.PublicKey()
	pb, _ := b.PublicKey()
	if !bytes.Equal(pa, pb) {
		t.Fatal("same seed produced different public keys")
	}
	if len(pa) != mldsa65.PublicKeySize {
		t.Fatalf("public key is %d bytes, want %d", len(pa), mldsa65.PublicKeySize)
	}
}

func TestMLDSASignerFromFile(t *testing.T) {
	seed := bytes.Repeat([]byte{0x01}, MLDSASeedSize)
	path := filepath.Join(t.TempDir(), "pq.key")
	if err := os.WriteFile(path, []byte(hex.EncodeToString(seed)+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := NewMLDSASignerFromHex(path); err != nil {
		t.Fatalf("load from file: %v", err)
	}
}

func TestMLDSARejectsBadInput(t *testing.T) {
	if _, err := NewMLDSASignerFromSeed(make([]byte, 31)); err == nil {
		t.Error("short seed accepted")
	}
	if _, err := NewMLDSASignerFromHex("/no/such/key"); err == nil {
		t.Error("missing key file accepted")
	}
	if _, err := VerifyMLDSA65(make([]byte, 10), []byte("m"), []byte("s")); err == nil {
		t.Error("short public key accepted")
	}
}
