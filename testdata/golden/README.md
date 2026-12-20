# Golden Replay Fixtures

This directory contains pinned, real Stellar Soroban transactions captured from
testnet and mainnet for offline regression testing in
`internal/simulator/golden_replay_test.go` (`TestGoldenReplay`).

Each JSON file stores the full transaction envelope, `result_meta_xdr`, ledger
metadata (`ledger_sequence`, `ledger_close_time`, `protocol_version`), pre-tx
`ledger_entries`, and the recorded on-chain outcome (`expected.successful`).
`TestGoldenReplay` never makes network calls.

## Fixtures

### Testnet

| Fixture | Outcome | Category / What it covers |
| --- | --- | --- |
| `testnet_255181d41330.json` | Success | Baseline clean Soroban invocation |
| `testnet_4802624d9c98.json` | Success | Address-authenticated invocation (`require_auth` with network passphrase) |
| `testnet_f605fb6ad8d2.json` | Failure | Baseline archived contract-data entry (TTL expired) |
| `testnet_e52663548cfe.json` | Failure | Budget / resource limit exceeded (`INVOKE_HOST_FUNCTION_RESOURCE_LIMIT_EXCEEDED`) |
| `testnet_3551a9936291.json` | Failure | Archived entry needing restore (`trying to access an archived contract data entry`) |
| `testnet_30eca47c0e84.json` | Failure | Authorization failure (`Unauthorized function call for address`) |
| `testnet_02c6d4610585.json` | Failure | Contract error (`#[contracterror]` trap during contract invocation) |
| `testnet_5167ed71352a.json` | Failure | Insufficient refundable fee (`INVOKE_HOST_FUNCTION_INSUFFICIENT_REFUNDABLE_FEE`) |
| `testnet_6a5df0c76e32.json` | Failure | SAC native transfer below reserve (`resulting balance is not within the allowed range`) |
| `testnet_3f23df5ff635.json` | Success | SAC token transfer |
| `testnet_a8a667d036ea.json` | Success | Cross-contract call (DEX swap invoking token transfer) |

### Mainnet

| Fixture | Outcome | Category / What it covers |
| --- | --- | --- |
| `mainnet_3942f520b251.json` | Success | Mainnet Soroban invocation (success) |
| `mainnet_a129b5c660f6.json` | Success | Mainnet Soroban invocation (success) |
| `mainnet_6a65026ef6ce.json` | Failure | Mainnet Soroban invocation (failure) |

## Re-capturing Fixtures

Fixtures are captured by `TestGenerateGoldenFixtures` in
`internal/simulator/golden_capture_test.go`. Because Soroban RPC only retains
`result_meta_xdr` for a rolling window, pick recent transactions if adding or
refreshing targets in `goldenFixtureTargets`.

### Testnet only

```bash
GENERATE_GOLDEN_FIXTURES=1 go test -run TestGenerateGoldenFixtures ./internal/simulator/... -v
```

When `ERST_GOLDEN_MAINNET_RPC` is unset, mainnet targets are skipped loudly.

### Testnet + Mainnet

Set `ERST_GOLDEN_MAINNET_RPC` to a working mainnet Soroban RPC endpoint
(Horizon no longer returns `result_meta_xdr` for mainnet transactions, so
mainnet capture reads `result_meta_xdr` from Soroban RPC `getTransaction`):

```bash
GENERATE_GOLDEN_FIXTURES=1 \
ERST_GOLDEN_MAINNET_RPC="https://mainnet.sorobanrpc.com" \
go test -run TestGenerateGoldenFixtures ./internal/simulator/... -v
```

## Running the Golden Replay Suite

Build `erst-sim` first (or set `ERST_SIM_PATH`), then run:

```bash
go test -run TestGoldenReplay ./internal/simulator/... -v
```

Any fixture that diverges due to a tracked simulator gap should be listed in
`knownLimitations` in `internal/simulator/golden_replay_test.go` with the
corresponding issue number.
