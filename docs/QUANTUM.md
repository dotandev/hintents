# Quantum readiness

This page states plainly what in Erstt resists a future quantum adversary, what
does not, and why.

## The threat

A cryptographically relevant quantum computer running Shor's algorithm would
break the elliptic-curve signatures in use today, including **Ed25519**, which is
what Stellar accounts and Erstt's classical audit signatures use. Hash functions
(SHA-256) and symmetric ciphers are only weakened, not broken.

The near-term risk for signatures is **long-lived evidence**. An audit log
signed today with Ed25519 alone could be forged once such a machine exists, so
its signature stops proving anything. Audit trails exist precisely to be
trusted years later.

## What Erstt does today

### Hybrid post-quantum audit signatures

`erst audit:sign` can co-sign every audit log with **ML-DSA-65** (FIPS 204, NIST
security category 3) alongside Ed25519:

```bash
erst audit:keygen --algorithm ed25519   --out audit-ed25519.pem
erst audit:keygen --algorithm ml-dsa-65 --out audit-pq.key

erst audit:sign --payload-file trace.json \
  --software-private-key audit-ed25519.pem \
  --pq-key audit-pq.key > signed.json

erst audit:verify --require-pq signed.json
```

- **Hybrid, not replacement.** Both signatures cover the same SHA-256 trace
  hash, and verification requires both to be valid. The log stays trustworthy
  if either scheme is broken: Ed25519 by a quantum computer, or ML-DSA by a
  classical cryptanalytic surprise in a young scheme.
- **Downgrade-resistant.** Removing the ML-DSA fields turns the log into a
  classical one. `--require-pq` rejects that, so verifiers that set a
  post-quantum policy cannot be downgraded.
- **Domain-separated.** ML-DSA signatures are bound to the FIPS 204 context
  string `erst-audit-v1`, so they cannot be replayed into another protocol
  that shares the key.
- **Hedged signing.** ML-DSA uses randomized (hedged) signing, which resists
  fault and side-channel attacks better than the deterministic variant.
- **Backward compatible.** Without `--pq-key`, output is unchanged (version
  `1.0.0`). Hybrid logs are version `1.1.0` and add `signature_algorithm`,
  `pq_algorithm`, `pq_signature` and `pq_public_key`.

The implementation uses Cloudflare's CIRCL library (`sign/mldsa/mldsa65`); see
`internal/signer/mldsa.go`.

### Crypto agility

Every signer implements `signer.Signer` with an explicit `Algorithm()`, and
signed logs name their algorithms. Adding or rotating a scheme is a new
`Signer` implementation, not a format break.

## What Erstt cannot change

- **Stellar transactions are Ed25519.** Erstt debugs and replays the network as
  it is. Account signatures on-chain are not quantum-resistant, and moving
  them is a Stellar protocol decision, not something a debugger can change.
  Soroban custom-account contracts *can* implement their own signature
  verification, and Erstt replays them like any other contract.
- **HSM keys.** PKCS#11 and AWS KMS signing remain classical until those
  providers expose ML-DSA. A hybrid log can still pair an HSM-held classical
  key with a software ML-DSA key.
- **Transport.** RPC traffic uses TLS from the Go standard library, which
  negotiates the hybrid `X25519MLKEM768` key exchange by default when the
  server supports it. Whether that happens depends on the RPC provider.

## Recommended policy

1. Co-sign every audit log you need to trust for more than a few years with
   `--pq-key`.
2. Verify with `--require-pq` in CI and in any downstream system that
   consumes audit logs.
3. Store the ML-DSA seed like any other signing key. It is a 32-byte secret,
   and `audit:keygen` writes it with `0600` permissions.
