// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package cmd

import (
	"bytes"
	"crypto/ed25519"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/dotandev/hintents/internal/signer"
	"github.com/spf13/cobra"
)

func ed25519PEM(t *testing.T) string {
	t.Helper()
	_, priv, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		t.Fatal(err)
	}
	return string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}))
}

// signAudit runs audit:sign with the given PQ key ("" for classical only)
// and returns the emitted JSON.
func signAudit(t *testing.T, pqKey string) []byte {
	t.Helper()
	t.Setenv("ERST_AUDIT_PQ_KEY", "")
	auditSignPayload = `{"input":{"amount":10,"to":"GABC"},"events":["a","b"]}`
	auditSignPayloadFile = ""
	auditSignSoftwareKey = ed25519PEM(t)
	auditSignHSMProvider = ""
	auditSignPQKey = pqKey
	t.Cleanup(func() { auditSignPQKey = "" })

	buf := &bytes.Buffer{}
	c := &cobra.Command{}
	c.SetOut(buf)
	if err := runAuditSign(c, nil); err != nil {
		t.Fatalf("runAuditSign: %v", err)
	}
	return buf.Bytes()
}

func pqSeedHex(t *testing.T) string {
	t.Helper()
	seed, err := signer.GenerateMLDSASeed()
	if err != nil {
		t.Fatal(err)
	}
	return hex.EncodeToString(seed)
}

func TestAuditSignHybridVerifies(t *testing.T) {
	out := signAudit(t, pqSeedHex(t))

	var env map[string]any
	if err := json.Unmarshal(out, &env); err != nil {
		t.Fatal(err)
	}
	if env["version"] != auditHybridVersion || env["pq_algorithm"] != signer.AlgorithmMLDSA65 || env["signature_algorithm"] != "ed25519" {
		t.Fatalf("hybrid fields missing: %v", env)
	}

	res, err := verifySignedAuditLog(out)
	if err != nil {
		t.Fatal(err)
	}
	if !res.ok(true) {
		t.Fatalf("hybrid log rejected: %+v", res)
	}
}

func TestAuditSignClassicalOnly(t *testing.T) {
	out := signAudit(t, "")
	if strings.Contains(string(out), "pq_signature") {
		t.Fatal("classical log must not carry PQ fields")
	}
	res, err := verifySignedAuditLog(out)
	if err != nil {
		t.Fatal(err)
	}
	if !res.ok(false) {
		t.Fatalf("classical log rejected: %+v", res)
	}
	if res.ok(true) {
		t.Fatal("--require-pq accepted a classical-only log")
	}
}

func TestAuditVerifyDetectsTampering(t *testing.T) {
	out := signAudit(t, pqSeedHex(t))

	mutate := func(f func(map[string]any)) []byte {
		var env map[string]any
		if err := json.Unmarshal(out, &env); err != nil {
			t.Fatal(err)
		}
		f(env)
		b, _ := json.Marshal(env)
		return b
	}
	flipHex := func(s string) string {
		b, _ := hex.DecodeString(s)
		b[len(b)/2] ^= 1
		return hex.EncodeToString(b)
	}

	cases := map[string][]byte{
		"payload": mutate(func(e map[string]any) {
			e["payload"].(map[string]any)["input"].(map[string]any)["amount"] = 11
		}),
		"ed25519 signature": mutate(func(e map[string]any) { e["signature"] = flipHex(e["signature"].(string)) }),
		"pq signature":      mutate(func(e map[string]any) { e["pq_signature"] = flipHex(e["pq_signature"].(string)) }),
		"pq public key":     mutate(func(e map[string]any) { e["pq_public_key"] = flipHex(e["pq_public_key"].(string)) }),
	}
	for name, data := range cases {
		res, err := verifySignedAuditLog(data)
		if err == nil && res.ok(false) {
			t.Errorf("tampered %s accepted: %+v", name, res)
		}
	}

	// Stripping the PQ signature downgrades to classical; --require-pq must catch it.
	stripped := mutate(func(e map[string]any) {
		delete(e, "pq_signature")
		delete(e, "pq_public_key")
		delete(e, "pq_algorithm")
	})
	res, err := verifySignedAuditLog(stripped)
	if err != nil {
		t.Fatal(err)
	}
	if res.ok(true) {
		t.Fatal("--require-pq accepted a log with the PQ signature stripped")
	}
}

func TestAuditKeygenWritesUsableKeys(t *testing.T) {
	dir := t.TempDir()
	t.Cleanup(func() { auditKeygenAlgorithm, auditKeygenOut = signer.AlgorithmMLDSA65, "" })

	for _, alg := range []string{signer.AlgorithmMLDSA65, "ed25519"} {
		path := filepath.Join(dir, alg+".key")
		auditKeygenAlgorithm, auditKeygenOut = alg, path
		buf := &bytes.Buffer{}
		c := &cobra.Command{}
		c.SetOut(buf)
		if err := runAuditKeygen(c, nil); err != nil {
			t.Fatalf("%s: %v", alg, err)
		}
		info, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		// Windows has no Unix permission bits; os.Stat reports 0666 there.
		if runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
			t.Errorf("%s: key file mode %v, want 0600", alg, info.Mode().Perm())
		}
		if !strings.Contains(buf.String(), "public key:") {
			t.Errorf("%s: public key not printed", alg)
		}

		// Refuses to overwrite.
		if err := runAuditKeygen(c, nil); err == nil {
			t.Errorf("%s: overwrote an existing key file", alg)
		}
	}

	if _, err := signer.NewMLDSASignerFromHex(filepath.Join(dir, signer.AlgorithmMLDSA65+".key")); err != nil {
		t.Errorf("generated ML-DSA key unusable: %v", err)
	}
	pemData, _ := os.ReadFile(filepath.Join(dir, "ed25519.key"))
	if _, err := signer.NewInMemorySignerFromPEM(string(pemData)); err != nil {
		t.Errorf("generated Ed25519 key unusable: %v", err)
	}
}
