# Changelog

All notable changes to the **Stellar ERST SDK** project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [v0.1.2] - 2026-12-10

{{CATEGORIES}}

---

## [v0.1.1] - 2026-12-10

{{CATEGORIES}}

---

### Changed
- **erst-sim runs on soroban-env-host 30 (protocol 30).** Mainnet and testnet
  are on protocol 30; the 27.x host rejected every recent contract call with
  "contract protocol number is newer than host". Contracts built for protocols
  27-29 still replay: the host runs ledger protocol 30 and executes older
  contracts under it. The default `protocol_version` is now 30, and an override
  the host cannot run is rejected with an explanation instead of the host's
  "ledger protocol version too old for host".
- Replay enforces the transaction's declared footprint: read-only keys reject
  writes and declared keys with no entry (nonces, balances the transaction
  creates) start absent instead of failing as "outside of the footprint".

### Fixed
- Successful transactions that authorize with `require_auth` no longer replay
  as `Error(Auth, InvalidAction)` "Unauthorized function call for address".
  The simulator never handed the host the operation's authorization entries or
  the transaction's source account, and verified signatures against a zeroed
  network id. It now passes both, and `erst debug` sends the network passphrase
  (new optional `network_passphrase` request field) so signatures are checked
  against the real network id. The two golden fixtures that were skipped as
  known divergences for this now replay as on chain.
- Replays of protocol 23+ transactions start from the real pre-transaction
  state. `ExtractPreTxLedgerState` ignored `TransactionMeta` V4, so read-write
  entries were fetched as they stand now (after the transaction) and entries
  the transaction created were treated as already present. Contract entries
  from metadata now also get their TTL, so writing them no longer fails with
  "unexpected contract entry without TTL".
- `erst` explains a contract built for a newer protocol than erst-sim
  supports: it names the protocol the contract needs and says erst-sim must be
  upgraded.

## [v0.1.0] - 2026-12-09

First release.

---

### Added
- Foundation for **Time-Travel Debugging & State Rollback**.
- `StateSnapshot` models in Rust simulator and Go SDK.
- Support for capturing ledger state before/after host function calls.

### Impact
- Developers will soon be able to rewind transactions in the interactive debugger.

---

## [v2.0.0] - 2026-03-20

### Added
- **Interactive Trace Viewer**: Searchable terminal UI for exploring transaction traces.
- **Performance Profiling**: Flamegraph generation for CPU and Memory consumption.
- **Audit Log Signing**: Support for software and PKCS#11 HSM (YubiKey) signing.
- **Protocol Handler**: `erst://` URI scheme for deep-linking into debug sessions.

### Changed
- Refactored RPC client for improved failover and rotation logic.
- Standardized error handling across all SDK modules.

### Fixed
- Resolved race conditions in concurrent contract invocations.
- Fixed XDR pointer compatibility issues in ledger tests.

### Impact
- Major upgrade providing much higher visibility into contract execution.
- HSM support enables production-grade audit trails.

---

## [v1.0.0] - 2026-01-15

### Added
- Initial release of the ERST toolchain.
- Basic transaction replay and simulation.
- Support for Stellar Testnet and Mainnet.
