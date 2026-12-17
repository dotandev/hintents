// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package cmd

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"os"

	"github.com/dotandev/hintents/internal/errors"
	"github.com/dotandev/hintents/internal/signer"
	"github.com/spf13/cobra"
)

var (
	auditKeygenAlgorithm string
	auditKeygenOut       string
	auditVerifyRequirePQ bool
)

var auditKeygenCmd = &cobra.Command{
	Use:     "audit:keygen",
	GroupID: "utility",
	Short:   "Generate an audit signing key (Ed25519 or post-quantum ML-DSA-65)",
	Long: `Generate a private key for 'erst audit:sign' and print its public key.

  ed25519    PKCS#8 PEM, for --software-private-key
  ml-dsa-65  FIPS 204 post-quantum key as a hex seed, for --pq-key

The private key is written to --out with 0600 permissions. Existing files are
never overwritten.

Examples:
  erst audit:keygen --algorithm ed25519 --out audit-ed25519.pem
  erst audit:keygen --algorithm ml-dsa-65 --out audit-pq.key`,
	Args: cobra.NoArgs,
	RunE: runAuditKeygen,
}

var auditVerifyCmd = &cobra.Command{
	Use:     "audit:verify [signed-log.json]",
	GroupID: "utility",
	Short:   "Verify a signed audit log produced by 'erst audit:sign'",
	Long: `Verify the trace hash and every signature on a signed audit log.

The log is read from the given file, or from stdin when no file is given.
Ed25519 signatures are always checked. When the log carries an ML-DSA-65
post-quantum co-signature it is checked too, and both must be valid.
--require-pq additionally rejects logs that have no post-quantum signature.

Examples:
  erst audit:verify signed.json
  erst audit:sign --payload-file p.json --pq-key pq.key | erst audit:verify --require-pq`,
	Args: cobra.MaximumNArgs(1),
	RunE: runAuditVerify,
}

func init() {
	auditKeygenCmd.Flags().StringVar(&auditKeygenAlgorithm, "algorithm", signer.AlgorithmMLDSA65, "Key algorithm: ed25519 or ml-dsa-65")
	auditKeygenCmd.Flags().StringVar(&auditKeygenOut, "out", "", "File to write the private key to (required)")
	_ = auditKeygenCmd.MarkFlagRequired("out")

	auditVerifyCmd.Flags().BoolVar(&auditVerifyRequirePQ, "require-pq", false, "Fail unless the log carries a valid post-quantum signature")

	rootCmd.AddCommand(auditKeygenCmd, auditVerifyCmd)
}

func runAuditKeygen(cmd *cobra.Command, _ []string) error {
	var (
		private []byte
		public  []byte
	)
	switch auditKeygenAlgorithm {
	case signer.AlgorithmMLDSA65:
		seed, err := signer.GenerateMLDSASeed()
		if err != nil {
			return err
		}
		s, err := signer.NewMLDSASignerFromSeed(seed)
		if err != nil {
			return err
		}
		public, _ = s.PublicKey()
		private = []byte(hex.EncodeToString(seed) + "\n")
	case "ed25519":
		pub, priv, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			return err
		}
		der, err := x509.MarshalPKCS8PrivateKey(priv)
		if err != nil {
			return err
		}
		public = pub
		private = pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})
	default:
		return errors.WrapValidationError(fmt.Sprintf("unsupported --algorithm %q (want ed25519 or ml-dsa-65)", auditKeygenAlgorithm))
	}

	f, err := os.OpenFile(auditKeygenOut, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return errors.WrapValidationError(fmt.Sprintf("cannot create %s: %v", auditKeygenOut, err))
	}
	if _, err := f.Write(private); err != nil {
		_ = f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}

	out := cmd.OutOrStdout()
	fmt.Fprintf(out, "algorithm:   %s\n", auditKeygenAlgorithm)
	fmt.Fprintf(out, "private key: %s (keep secret)\n", auditKeygenOut)
	fmt.Fprintf(out, "public key:  %s\n", hex.EncodeToString(public))
	return nil
}

// signedAuditEnvelope mirrors the JSON written by audit:sign.
type signedAuditEnvelope struct {
	Version            string          `json:"version"`
	TraceHash          string          `json:"trace_hash"`
	Signature          string          `json:"signature"`
	PublicKey          string          `json:"public_key"`
	SignatureAlgorithm string          `json:"signature_algorithm,omitempty"`
	PQAlgorithm        string          `json:"pq_algorithm,omitempty"`
	PQSignature        string          `json:"pq_signature,omitempty"`
	PQPublicKey        string          `json:"pq_public_key,omitempty"`
	Payload            json.RawMessage `json:"payload"`
}

// auditVerification is the outcome of verifying a signed audit log.
type auditVerification struct {
	HashValid      bool
	ClassicalValid bool
	PQPresent      bool
	PQValid        bool
}

func (v auditVerification) ok(requirePQ bool) bool {
	if !v.HashValid || !v.ClassicalValid {
		return false
	}
	if v.PQPresent && !v.PQValid {
		return false
	}
	return !requirePQ || v.PQPresent
}

func verifySignedAuditLog(data []byte) (auditVerification, error) {
	var res auditVerification
	var env signedAuditEnvelope
	if err := json.Unmarshal(data, &env); err != nil {
		return res, errors.WrapValidationError(fmt.Sprintf("invalid signed log JSON: %v", err))
	}
	if len(env.Payload) == 0 {
		return res, errors.WrapValidationError("signed log has no payload")
	}

	// Recompute the hash exactly as audit:sign does: canonical JSON of the
	// decoded payload.
	var payload interface{}
	if err := json.Unmarshal(env.Payload, &payload); err != nil {
		return res, errors.WrapValidationError(fmt.Sprintf("invalid payload: %v", err))
	}
	canonical, err := marshalCanonical(payload)
	if err != nil {
		return res, errors.WrapMarshalFailed(err)
	}
	hash := sha256.Sum256(canonical)
	res.HashValid = hex.EncodeToString(hash[:]) == env.TraceHash

	if env.SignatureAlgorithm != "" && env.SignatureAlgorithm != "ed25519" {
		return res, errors.WrapValidationError(fmt.Sprintf("unsupported signature_algorithm %q", env.SignatureAlgorithm))
	}
	pub, err := hex.DecodeString(env.PublicKey)
	if err != nil || len(pub) != ed25519.PublicKeySize {
		return res, errors.WrapValidationError("public_key is not a hex Ed25519 public key")
	}
	sig, err := hex.DecodeString(env.Signature)
	if err != nil {
		return res, errors.WrapValidationError("signature is not hex")
	}
	res.ClassicalValid = ed25519.Verify(pub, hash[:], sig)

	if env.PQSignature != "" || env.PQPublicKey != "" || env.PQAlgorithm != "" {
		res.PQPresent = true
		if env.PQAlgorithm != signer.AlgorithmMLDSA65 {
			return res, errors.WrapValidationError(fmt.Sprintf("unsupported pq_algorithm %q", env.PQAlgorithm))
		}
		pqPub, err := hex.DecodeString(env.PQPublicKey)
		if err != nil {
			return res, errors.WrapValidationError("pq_public_key is not hex")
		}
		pqSig, err := hex.DecodeString(env.PQSignature)
		if err != nil {
			return res, errors.WrapValidationError("pq_signature is not hex")
		}
		res.PQValid, err = signer.VerifyMLDSA65(pqPub, hash[:], pqSig)
		if err != nil {
			return res, errors.WrapValidationError(err.Error())
		}
	}
	return res, nil
}

func runAuditVerify(cmd *cobra.Command, args []string) error {
	var (
		data []byte
		err  error
	)
	if len(args) == 1 {
		data, err = os.ReadFile(args[0])
	} else {
		data, err = io.ReadAll(cmd.InOrStdin())
	}
	if err != nil {
		return errors.WrapValidationError(fmt.Sprintf("failed to read signed log: %v", err))
	}

	res, err := verifySignedAuditLog(data)
	if err != nil {
		return err
	}

	out := cmd.OutOrStdout()
	mark := func(ok bool) string {
		if ok {
			return "valid"
		}
		return "INVALID"
	}
	fmt.Fprintf(out, "trace hash:            %s\n", mark(res.HashValid))
	fmt.Fprintf(out, "ed25519 signature:     %s\n", mark(res.ClassicalValid))
	switch {
	case res.PQPresent:
		fmt.Fprintf(out, "ml-dsa-65 signature:   %s\n", mark(res.PQValid))
	case auditVerifyRequirePQ:
		fmt.Fprintln(out, "ml-dsa-65 signature:   MISSING (required by --require-pq)")
	default:
		fmt.Fprintln(out, "ml-dsa-65 signature:   absent (classical only; not quantum-resistant)")
	}

	if !res.ok(auditVerifyRequirePQ) {
		return errors.WrapValidationError("audit log verification failed")
	}
	fmt.Fprintln(out, "result:                OK")
	return nil
}
