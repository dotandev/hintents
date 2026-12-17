// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package signer

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"os"
	"strings"

	"github.com/cloudflare/circl/sign/mldsa/mldsa65"
)

// AlgorithmMLDSA65 is the FIPS 204 ML-DSA-65 parameter set (NIST security
// category 3), a post-quantum signature scheme.
const AlgorithmMLDSA65 = "ml-dsa-65"

// MLDSAContext is the FIPS 204 context string erst binds every ML-DSA
// signature to. It provides domain separation: a signature erst produced for
// an audit log cannot be replayed as a valid signature in another protocol
// that uses the same key.
var MLDSAContext = []byte("erst-audit-v1")

// MLDSASeedSize is the size of an ML-DSA-65 private seed in bytes.
const MLDSASeedSize = mldsa65.SeedSize

// MLDSASigner signs with ML-DSA-65 using a key held in memory.
type MLDSASigner struct {
	priv *mldsa65.PrivateKey
	pub  *mldsa65.PublicKey
}

// GenerateMLDSASeed returns a fresh random ML-DSA-65 seed.
func GenerateMLDSASeed() ([]byte, error) {
	seed := make([]byte, MLDSASeedSize)
	if _, err := rand.Read(seed); err != nil {
		return nil, &Error{Op: "mldsa", Msg: "generate seed", Err: err}
	}
	return seed, nil
}

// NewMLDSASignerFromSeed derives an ML-DSA-65 key pair from a 32-byte seed.
func NewMLDSASignerFromSeed(seed []byte) (*MLDSASigner, error) {
	if len(seed) != MLDSASeedSize {
		return nil, &Error{Op: "mldsa", Msg: fmt.Sprintf("seed must be %d bytes, got %d", MLDSASeedSize, len(seed))}
	}
	var s [mldsa65.SeedSize]byte
	copy(s[:], seed)
	pub, priv := mldsa65.NewKeyFromSeed(&s)
	return &MLDSASigner{priv: priv, pub: pub}, nil
}

// NewMLDSASignerFromHex derives a signer from a hex-encoded seed. If value
// is not hex it is treated as the path of a file containing the hex seed.
func NewMLDSASignerFromHex(value string) (*MLDSASigner, error) {
	value = strings.TrimSpace(value)
	seed, err := hex.DecodeString(value)
	if err != nil {
		data, readErr := os.ReadFile(value)
		if readErr != nil {
			return nil, &Error{Op: "mldsa", Msg: "key is neither a hex seed nor a readable file", Err: readErr}
		}
		seed, err = hex.DecodeString(strings.TrimSpace(string(data)))
		if err != nil {
			return nil, &Error{Op: "mldsa", Msg: "key file does not contain a hex seed", Err: err}
		}
	}
	return NewMLDSASignerFromSeed(seed)
}

// Sign produces a hedged (randomized) ML-DSA-65 signature over data, bound
// to MLDSAContext.
func (s *MLDSASigner) Sign(data []byte) ([]byte, error) {
	sig := make([]byte, mldsa65.SignatureSize)
	if err := mldsa65.SignTo(s.priv, data, MLDSAContext, true, sig); err != nil {
		return nil, &Error{Op: "mldsa", Msg: "sign", Err: err}
	}
	return sig, nil
}

// PublicKey returns the encoded ML-DSA-65 public key.
func (s *MLDSASigner) PublicKey() ([]byte, error) {
	return s.pub.Bytes(), nil
}

// Algorithm returns AlgorithmMLDSA65.
func (s *MLDSASigner) Algorithm() string {
	return AlgorithmMLDSA65
}

// VerifyMLDSA65 checks an ML-DSA-65 signature produced by MLDSASigner.
func VerifyMLDSA65(publicKey, data, signature []byte) (bool, error) {
	if len(publicKey) != mldsa65.PublicKeySize {
		return false, &Error{Op: "mldsa", Msg: fmt.Sprintf("public key must be %d bytes, got %d", mldsa65.PublicKeySize, len(publicKey))}
	}
	var pk mldsa65.PublicKey
	if err := pk.UnmarshalBinary(publicKey); err != nil {
		return false, &Error{Op: "mldsa", Msg: "decode public key", Err: err}
	}
	return mldsa65.Verify(&pk, data, MLDSAContext, signature), nil
}
