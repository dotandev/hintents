# Replay Fidelity: Known Limitations

This document tracks the ways a local `erst` replay can differ from what
actually happened on the real network, per ROADMAP.md §1.3's closing
condition: each gap is either fixed, or documented here as an explicit
limitation. It is not a general troubleshooting guide — it's a list of
specific, diagnosed divergences between local replay and on-chain reality.

The golden replay suite (`internal/simulator/golden_replay_test.go`,
ROADMAP.md §1.2) is what surfaces these in practice: it replays real, pinned
transactions and asserts the local result matches what the network recorded.
All three fixtures currently match; divergences the repo knows about are
tracked as `knownLimitations` entries in that file rather than hidden or
silently passed.

## 1. Authorization did not reach the host (fixed)

**Status: fixed.**

Successful address-authenticated transactions used to replay as:

```
Host(HostError: Error(Auth, InvalidAction)
...
[Diagnostic Event] ..., data:"escalating error to VM trap from failed host function call: require_auth"
[Diagnostic Event] ..., data:["Unauthorized function call for address", G...]
```

This was first attributed to `network_id` being zeroed, but the immediate
cause was that the simulator never gave the host the operation's
authorization entries or the transaction's source account. The host's default
authorization manager enforces with an empty entry list, so every
`require_auth`, including `SourceAccount` credentials that need no signature,
failed. The zeroed `network_id` would have broken signature checks next.

The simulator now sets the source account (the inner transaction's for a fee
bump, the operation's own when it has one) and the operation's `auth` entries
before each invocation, and `erst debug` sends `network_passphrase` so the
host verifies signatures against the real network id. Requests without a
passphrase switch the host to recording authorization, so `require_auth`
succeeds and the call can still be stepped through, but signatures are not
checked. The two golden fixtures that were skipped as known divergences for
this now replay as on chain.

## 2. Ledger entries fetched for an uncovered footprint key are current, not historical

**Status: documented, not fixed.**

When transaction metadata doesn't cover a footprint key, `Client
.ResolveReplayState` (`internal/rpc/footprint.go`) falls back to
`GetLedgerEntries`, which returns the entry as it stands *now* — exact for
contract code (immutable once deployed), an approximation for contract data
that may have changed since the transaction's ledger closed. There is no
archival ledger-state source wired up.

Read-only entries are the ones affected: they never appear as ledger entry
changes in the metadata, so they are always fetched as they are now.
Read-write entries come from the metadata's pre-images, including protocol
23+ (`TransactionMeta` V4) metadata, which `ExtractPreTxLedgerState` used to
ignore: before that fix every V4 replay started from post-transaction state,
so entries the transaction created (nonces, new balances) already existed and
updated entries held their new values.

Contract entries taken from metadata usually arrive without their TTL entry.
`ResolveReplayState` fetches the current TTL for them (a TTL only grows, so it
is at least the pre-transaction one); if the entry no longer exists on the
network, the simulator treats it as live at the replay ledger rather than
leaving it without a TTL, which the host refuses to write.

This is sharper than it first appears: the golden suite's fixture-capture
attempt discovered that once a network's protocol has moved past a given
version, the *live RPC data needed to replay a transaction from that earlier
era* is often not just stale but **entirely gone** — Soroban RPC's
`getTransaction` only retains result-meta XDR for a short rolling window, far
shorter than Horizon's transaction history. An attempt to pin golden fixtures
from testnet's protocol-27 era (to match the simulator's then-current pinned
host version) failed outright with `ResolveReplayState` errors on every
candidate, because the metadata had already expired from RPC by the time it
was fetched — not approximated, unavailable. See the comment on
`goldenFixtureTargets` in `internal/simulator/golden_capture_test.go` for the
full account.

**Closes when:** an archival ledger-state source (e.g. a Stellar history
archive reader) is wired into the replay-state resolution path as a fallback
when live RPC no longer has the data.

## 3. Mainnet transactions currently can't be captured as golden fixtures at all

**Status: documented, not fixed; related to item 2 but distinct.**

Separately from the historical-data problem above, **current** mainnet
transactions also failed fixture capture: Horizon no longer serves
`result_meta_xdr` for mainnet transactions (confirmed directly — present and
populated for a testnet transaction, empty for an equally recent mainnet
one), and the client's fallback to Soroban RPC's `getTransaction` via the
public demo endpoint (`ValidationCloudMainnet`) did not succeed either. The
golden suite is testnet-only for now as a result; ROADMAP.md §1.2's ask for
"mainnet and testnet" fixtures isn't fully met yet.

**Closes when:** either a reliable mainnet Soroban RPC endpoint is identified
and wired in (possibly requiring an API key rather than the public demo
endpoint), or mainnet's own archival/history-archive access (item 2) covers
this too.

## 4. Replays use the matching host protocol when available

**Status: fixed for protocols 29 and 30; older protocols still use protocol 30.**

The default `erst-sim` is built on `soroban-env-host` 30, and release archives
also include `erst-sim-p29`, built on host 29. `erst debug` reads the
transaction ledger's protocol from its ledger header and selects the matching
binary when available. If a matching binary is absent, it prints a warning and
replays with the default binary. `--protocol-version` remains available to
override the ledger's protocol selection.

`erst debug <transaction-hash> --protocol-diff 29,30` runs both host versions
and compares execution outcome, CPU and memory usage, estimated fee bounds,
and events. Fee values are simulator estimates, not the transaction's actual
charged fee. Other protocol versions currently fall back to the default
protocol-30 host.

## 5. Transaction resource limits are enforced during replay

**Status: fixed for Soroban transaction replay.**

Transactions with `SorobanTransactionData` now run through
`soroban_env_host::e2e_invoke::invoke_host_function`, with the transaction's
declared instructions, footprint, disk-read bytes, write bytes, source account,
authorization entries, and ordered ledger entries (including TTL metadata).
Instruction, read-byte, and write-byte overruns return
`Budget, ExceededLimit`; the host entry point enforces footprint membership and
access type. Ledger changes and contract/diagnostic events from that invocation
are carried into the simulator's existing state and response paths.

Local WASM requests without Soroban transaction data continue to use the bare
host invocation path and its simulator-configured limits.
