# Erstt SDK and Erstt Guard: product and engineering spec

Status: draft for review. Owner: Erstt maintainers. Last updated: 2026-12-10.

## 1. The bet

Erstt already knows why a Soroban transaction failed: it replays it against
the real ledger state in the real host and maps the failure to a cause. Today
only developers see that. This spec takes the same engine to the people who
sign transactions, through the wallets and apps they already use.

The product has two layers:

- **Erstt SDK**: libraries that let any wallet, dapp, payment app or AI agent
  check a transaction before it is signed, explain any transaction after it
  lands, and fix the common failures automatically.
- **Erstt Guard**: a consumer app (mobile and web) built on the SDK. It is the
  reference integration, the demo for SCF, and a useful product on its own:
  a safety check and explainer for every Stellar transaction you touch.

The pitch in one line: **no Stellar user should sign something they do not
understand, or see a failure they cannot fix.**

There is no transaction-preview or transaction-firewall layer on Stellar
today comparable to what wallets on other chains rely on. Soroban makes it
both more necessary (contracts can move any asset, authorization entries are
opaque) and more achievable (simulation is deterministic, contracts publish
specs, builds can be attested with SEP-55).

## 2. Who uses it

| User | Job to be done | What they get |
| --- | --- | --- |
| Someone signing in a wallet | "What am I agreeing to, and will it work?" | A plain preview of what leaves and enters their account, risk flags, and a warning before a failure costs a fee. |
| Someone whose transaction failed | "Why, and what do I do now?" | One sentence of cause, one action, and often a one-tap fix. |
| A wallet or dapp team | Fewer failed transactions and support tickets | Drop-in components and an API; a dashboard of the failures their users hit. |
| A smart-wallet (passkey, policy) builder | Show what a custom account's authorization allows | Readable auth trees and policy checks. |
| An AI agent holding funds | Act within limits | A policy engine evaluated on the simulated outcome before signing. |
| A protocol team (DEX, lending, payments) | Their users understand their contract's errors | A published error and event catalog that every SDK integration renders. |

## 3. Use cases

Each use case states what the user sees, how the SDK produces it, and how we
measure it. They are ordered by how directly they reuse what Erstt has now.

### 3.1 Explain a failure, in the user's language

The user sees: "Payment failed: your account needs 1.2 XLM more to stay above
the minimum balance. Add XLM and try again." A developer view sits one tap
away with the host error, contract error name, call stack and source line.

How: given a transaction hash, the engine replays it with the matching
protocol-29 or protocol-30 host when available (real auth and pre-state, as
`erst debug` does today), then a classifier maps the result to a cause from
the **failure taxonomy** (section 5.4). Contract errors are
named from the contract's own spec (`#[contracterror]` enums) and, when the
protocol has published one, its human message from the catalog.

Measure: share of failures with a specific cause (target 90% of a mainnet
corpus) and a correct cause (target 95% of those, human-reviewed sample).

### 3.2 Stop a failure before it is signed (pre-sign check)

The user sees, before signing: "This swap will fail: the pool price moved past
your 1% slippage limit. Refresh the quote."

How: simulate the exact envelope against current state (Soroban RPC
`simulateTransaction` for the fast path, the Erstt engine for depth), and run
the same classifier on a simulated failure. Classic operations are checked
against the account's current entries (balance, reserve, trustline, limits,
flags, sequence).

Measure: p95 latency under 800 ms for the fast path; fee spend saved per
1,000 transactions (failed Soroban transactions still pay fees).

### 3.3 Clear signing: what this transaction will actually do

The user sees, before signing:

```
You send      250.00 USDC   to  GBOB...7RA (in your contacts as "Bob")
You receive     0.00
Network fee     0.0124 XLM (max 0.05 XLM)
This also lets  CAQ4...SWAP spend up to 1,000 USDC until ledger 61,200,000
```

How: the simulation's diagnostic and contract events give the asset movements
(SEP-41 `transfer`, `mint`, `burn`, `approve`; since protocol 23, classic
asset movements also emit unified events), and the footprint plus the
authorization entries say which contracts can act with the user's signature.
The **balance-diff engine** (section 5.3) folds these into per-account,
per-asset deltas. Protocol decoders (section 5.5) turn known contract calls
into sentences ("Swap 250 USDC for at least 1,190 XLM on Soroswap").

Measure: share of simulated mainnet transactions where every asset movement
is accounted for (target 99%; anything unaccounted is shown as "unknown
effect" and flagged, never hidden).

### 3.4 Risk flags (transaction firewall)

Flags with evidence, never vague warnings:

- **Authorization scope**: a signature that authorizes more than the visible
  call (sub-invocations to other contracts, `require_auth` on the root of a
  deep tree, auth entries valid for many ledgers).
- **Unlimited or long-lived approvals** (`approve` with a huge amount or a far
  expiration).
- **Unverified code**: no SEP-55 build attestation for the contract's WASM, or
  a WASM hash that differs from the one the user approved last time.
- **Upgradeable by a single key**: the contract exposes an upgrade path held
  by one account (the explorer's health check does this today).
- **New or unknown contract**: deployed in the last N days, no history with
  this user, not in any allowlist.
- **Known-bad lists**: community and partner-maintained denylists, signed and
  versioned.
- **Lookalike addresses**: a destination that shares a prefix and suffix with
  an address in the user's history but is a different account.

How: a declarative rules engine over a normalized **TransactionAnalysis**
(section 5.2). Each rule emits a finding with a severity, a stable code, the
evidence, and a suggested action. Apps choose policy: warn, require an extra
confirmation, or block.

Measure: false-positive rate on a labeled corpus (target under 2% for "block"
severity), and coverage of a seeded set of known drainer patterns.

### 3.5 One-tap fixes

Many failures have a mechanical fix. The SDK builds the corrected transaction
and the user approves it:

| Failure | Fix the SDK builds |
| --- | --- |
| Missing trustline for a classic asset | `ChangeTrust`, then the original payment |
| Below minimum reserve | Show the exact shortfall; optionally a top-up request link |
| Archived contract data or code | `RestoreFootprint` from the simulation's restore preamble, then the original call |
| Resource fee or instructions too low | Re-simulate, add a safety margin, rebuild |
| Stale sequence number | Refresh from the ledger and rebuild |
| Slippage or price moved | Re-quote through the protocol decoder, show the new terms |
| Fee too low during surge pricing | Fee-bump with the current fee stats |

Every fix is shown as its own clear-signing preview. The SDK never signs.

Measure: share of failed attempts that succeed after an SDK fix.

### 3.6 Archival watch (state expiry)

Soroban data expires. A user's position in a lending pool, an escrow or a
smart-wallet signer can become archived and need restoring at a cost.

The user sees: "Your Blend position's data will be archived in about 12 days.
Extend it now for about 0.03 XLM."

How: track the TTL of the ledger entries an account's contracts depend on
(the explorer's health panel computes this today), notify ahead of expiry,
build `ExtendFootprintTTL` or `RestoreFootprint` on demand.

### 3.7 Readable activity and receipts

An account's history as sentences, not operation codes: "Received 50 USDC
from Alice", "Supplied 1,000 XLM to Blend", "Your swap on Soroswap failed:
price moved. No funds left your account; fee 0.0021 XLM."

How: the same event decoders and protocol decoders as clear signing, applied
to confirmed transactions (Soroban RPC `getEvents`, `getTransactions`).

### 3.8 Smart wallets and custom accounts

Passkey and policy wallets authorize through a contract's `__check_auth`.
The SDK shows which signer and which policy will be asked to approve,
simulates the custom account's check, and explains a rejection ("Your daily
limit of 100 USDC would be exceeded by 25 USDC").

### 3.9 Agent wallets: policy before signature

AI agents increasingly hold keys. An agent framework calls the SDK with a
policy ("at most 50 USDC per day, only to these contracts, never approve")
and the simulated analysis. The SDK returns allow or deny with reasons. This
extends `erst mcp`, which already exposes Erstt to agents, from debugging to
spending control.

### 3.10 Support and operations for integrators

With the integrator's opt-in, failures are aggregated by cause per app and
per contract: "23% of failed swaps this week: slippage; 9%: missing
trustline for yUSDC". A support link (`erst://` deep link, already handled by
the CLI) opens the full replay for an engineer. No personal data is
collected; see section 7.

## 4. Product surfaces

- `@erstt/core`: analysis, decoding and explanation. Pure TypeScript, no
  network, runs in browsers, React Native, Node and workers.
- `@erstt/client`: the network layer (Soroban RPC, Horizon where needed, the
  Erstt engine API) with retries, caching and timeouts.
- `@erstt/react` and `@erstt/react-native`: hooks (`useTransactionPreview`,
  `useExplainFailure`, `useArchivalWatch`) and accessible components (signing
  sheet, failure card, activity row). Themeable; text is localized.
- **Wallet adapter**: wraps Stellar Wallets Kit's `signTransaction` so every
  supported wallet gets a pre-sign check with one line of setup.
- **Erstt engine API**: the hosted replay and simulation service, self-hostable
  as one Docker image (the playground API's deployment model).
- **Erstt Guard app**: web first (fast to ship, shareable links), then a React
  Native app with share-sheet entry ("Explain this transaction") and push
  notifications for archival and failure alerts.
- **Go and Rust**: the CLI stays the developer tool; its replay and decoding
  logic becomes the engine the API serves.

## 5. Engineering

### 5.1 Architecture

```
app or wallet
  -> @erstt/react | @erstt/react-native | wallet adapter
     -> @erstt/core     analyze, classify, explain, rules (local, sync)
     -> @erstt/client   fetch state, simulate, replay (network, async)
          -> Soroban RPC          fast path: simulateTransaction, getLedgerEntries
          -> Erstt engine API      deep path: full replay in erst-sim, source mapping
               -> Go service (CLI internals) + erst-sim (soroban-env-host 29/30)
```

Two paths, by design:

- **Fast path** (pre-sign, under 800 ms p95): RPC simulation plus local
  analysis. Works without the Erstt API at all, so integrators can adopt the
  SDK with zero new infrastructure.
- **Deep path** (failure explanation, risk analysis that needs a full trace):
  the Erstt engine replays in the real host with diagnostics on, returns the
  call tree, events, budget and, when available, the source location.

### 5.2 The analysis model

Everything renders from one normalized, versioned structure, so the UI,
rules, explanations and the API share a single source of truth:

```ts
interface TransactionAnalysis {
  schema: 'erst.analysis/1';
  network: 'mainnet' | 'testnet' | 'futurenet' | string;
  envelopeHash: string;
  outcome:
    | { kind: 'success' }
    | { kind: 'failure'; cause: FailureCause; at: CallSite | null };
  operations: OperationSummary[];      // decoded, one per op
  effects: AssetDelta[];               // per account, per asset, signed amounts
  authorizations: AuthGrant[];         // who signs what, scope, expiry
  invocations: CallTree;               // contract call tree with args, results
  ledgerAccess: FootprintEntry[];      // reads, writes, TTL, archival state
  fees: { inclusion: Stroops; resource: Stroops; refundable: Stroops; max: Stroops };
  findings: Finding[];                 // rules output, see 5.6
  provenance: { engine: string; protocol: number; ledger: number; source: 'rpc' | 'replay' };
}
```

The schema is published as JSON Schema alongside the existing IPC schemas in
`docs/schema/`, and the Go service and TypeScript packages are both tested
against it.

### 5.3 Balance-diff engine

Turns events into exact asset deltas:

1. Collect contract events from the simulation or replay (diagnostic events
   included, so failed inner calls are visible).
2. Decode SEP-41 token events and, from protocol 23 on, unified classic asset
   events, into `(from, to, asset, amount)` movements.
3. Resolve each asset contract to a display asset (SAC to `CODE:ISSUER`,
   custom tokens through `name`, `symbol`, `decimals`, cached).
4. Net per account. Anything that changes contract storage the user owns but
   emits no event becomes an explicit "unrecognized state change" effect.

Correctness check: on a replay, compare the computed deltas with the
transaction's actual ledger changes from its result metadata. Any mismatch is
logged as an engine bug with the transaction attached.

### 5.4 Failure taxonomy and classifier

A stable, versioned list of causes, each with a code, a user message, a
developer message and, when possible, a fix builder:

- **Account and classic**: `insufficient_balance`, `below_min_reserve`,
  `no_trustline`, `trustline_limit`, `not_authorized_asset`, `bad_sequence`,
  `account_missing`, `bad_auth_threshold`, `fee_too_low`.
- **Soroban resources**: `resource_limit_exceeded` (cpu, memory, read bytes,
  write bytes, entries), `resource_fee_too_low`, `entry_archived`,
  `footprint_mismatch`.
- **Authorization**: `auth_missing_signature`, `auth_wrong_signer`,
  `auth_expired`, `custom_account_rejected`.
- **Contract**: `contract_error` with the spec name and catalog message,
  `contract_trap` (panic, unreachable, arithmetic overflow) with source
  location when debug info exists.
- **Market**: `slippage_exceeded`, `price_stale`, `liquidity_insufficient`,
  recognized through protocol decoders.

The classifier is ordered rules over the analysis, not a free-form model, so
results are deterministic and testable. An optional LLM layer may rephrase
messages for tone or language, but never chooses the cause.

The existing Go suggestion engine (`internal/decoder/suggestions.go`) and the
error catalog in `docs-site/reference/error-suggestions.mdx` are the starting
point; the taxonomy replaces their ad-hoc strings with codes.

### 5.5 Protocol decoders and the catalog

Most clarity comes from knowing specific contracts. Decoders are **data, not
code** wherever possible:

- A catalog entry maps a contract (by WASM hash and by contract ID) to: a
  display name, function-level templates ("Swap {amount_in} {token_in} for
  at least {amount_out_min} {token_out}"), error messages for its error enum,
  event templates, and risk notes.
- Entries are submitted by protocol teams as pull requests to a catalog
  repository, reviewed, and published as a signed, versioned bundle. The SDK
  verifies the signature and pins a bundle version; it never downloads code.
- Where a template cannot express a decoder, a small sandboxed TypeScript
  decoder is allowed in the bundle only after review, and runs with no network
  or storage access.
- Generic fallback for unknown contracts: function names and argument names
  from the contract spec, typed values, doc comments. The explorer already
  renders this.

Initial targets: the stablecoin and asset SACs, Soroswap, Blend, Aquarius,
Phoenix, and the most-invoked contracts in a 30-day mainnet sample.

### 5.6 Rules engine

```ts
interface Rule {
  id: string;                        // e.g. 'auth.scope.deep-subinvocation'
  severity: 'info' | 'warn' | 'danger';
  evaluate(a: TransactionAnalysis, ctx: RuleContext): Finding[];
}
interface Finding { rule: string; severity: Severity; title: string; evidence: Evidence[]; action?: Action }
```

`RuleContext` carries the user's history (local only, provided by the app),
allowlists and denylists, SEP-55 verification results and contract metadata.
Rules are pure functions, unit-tested against fixtures, and versioned with
the bundle so a finding's meaning never changes silently.

### 5.7 The engine service

- Built from the Go CLI internals that already exist: RPC clients with
  failover, state resolution from result metadata, `erst-sim` replay, the
  decoder. Exposed as a REST API (`/v1/simulate`, `/v1/replay`,
  `/v1/analyze`, `/v1/explain`) with the analysis model as the response.
- Stateless workers, a pool of warm `erst-sim` processes, and a
  content-addressed cache (an analysis of a confirmed transaction never
  changes, so it is cached forever by hash and network).
- Ledger-state fetches go through a cache keyed by ledger key and ledger
  sequence, shared across requests.
- API keys for rate limits and per-app dashboards; anonymous use allowed at a
  lower rate. Self-hosting is one Docker image plus an RPC URL.
- Protocol upgrades are day-zero work: the simulator tracks the network
  protocol (it moved from 27 to 30 this month), with a golden replay suite
  run against every release.

### 5.8 Running the engine on the device (research track)

The strongest privacy and latency story is simulation without any server. The
research question is whether `soroban-env-host` compiles to `wasm32` for the
browser and React Native (Hermes) with acceptable size and speed. A two-week
spike measures binary size, cold-start time and replay time on a corpus;
the result decides whether a local engine ships in phase 3. The fast path
does not depend on this.

### 5.9 Quality: corpus, evaluation and regression

- **Corpus**: thousands of real mainnet and testnet transactions, sampled
  across failure causes and protocols, stored with their expected analysis.
- **Evaluation**: cause accuracy, effect completeness, rule precision and
  recall, latency. Reported per release; a drop blocks the release.
- **Differential checks**: simulated effects against actual result-metadata
  changes; Erstt replay against the network result.
- **Property tests** for the balance-diff engine (deltas net to zero per
  asset across all accounts, except mints and burns).

### 5.10 Performance budgets

| Path | Budget |
| --- | --- |
| `@erstt/core` analysis of a simulated envelope | under 20 ms on a mid-range phone |
| Fast pre-sign check (RPC simulation + analysis) | under 800 ms p95 |
| Deep replay of a confirmed transaction (cache miss) | under 3 s p95 |
| Cached analysis | under 100 ms p95 |
| `@erstt/core` bundle | under 60 KB gzipped, tree-shakeable; XDR decoding shared with stellar-sdk |

## 6. Erstt Guard (the consumer app)

- **Explain anything**: paste, scan or share a transaction hash, a payment
  link or a raw envelope; get the preview or the explanation, with the
  developer view one tap away.
- **Check before you sign**: open a pending transaction from a wallet or dapp
  (share sheet, deep link, WalletConnect request preview) and see clear
  signing plus findings.
- **Watch my accounts** (read-only, public keys only): alerts for failed
  transactions, incoming payments, approvals granted, and positions about to
  be archived; one-tap fixes open in the user's wallet.
- **Approvals manager**: every allowance the account has granted, with a
  one-tap revoke transaction.
- **No custody**: Guard never holds keys and never signs.

## 7. Security and privacy

- The SDK never signs and never holds keys. Fix builders return unsigned
  transactions.
- `@erstt/core` runs locally. Network calls send only the envelope or hash and
  public ledger keys; no device identifiers, contacts or history leave the
  device. User history used by rules stays in the app.
- Catalog bundles are signed; the SDK refuses unsigned or downgraded bundles.
- Integrators choose fail-open or fail-closed when the engine is unreachable;
  the default shows "could not check" rather than silently passing.
- The engine API is rate-limited and stateless; aggregated integrator metrics
  contain causes and contract IDs, never account IDs unless the integrator
  opts in.
- Audits: the SDK's fix builders and rules engine before 1.0 (the Soroban
  Audit Bank covers contract audits; this is off-chain code, so a separate
  review is budgeted).

## 8. Roadmap (aligned to SCF tranches)

| Phase | Weeks | Ships | Done when |
| --- | --- | --- | --- |
| 1. Explain | 0-6 | `@erstt/core` (analysis model, taxonomy, classifier, balance-diff), `@erstt/client` fast path, engine API `/v1/explain` and `/v1/analyze`, Guard web: explain any transaction | 90% of the corpus gets a specific cause; Guard live on mainnet |
| 2. Prevent | 6-12 | Pre-sign check, clear signing, rules engine with 15+ rules, fix builders for the top 6 failures, React components, wallet adapter, first catalog bundle (5 protocols) | One wallet integration in production; failures prevented measured |
| 3. Protect | 12-18 | Archival watch, approvals manager, agent policy engine, React Native app, integrator dashboard, local-engine spike result | Three integrations; Guard mobile in stores |

## 9. What we measure

- Wallets and apps integrated; transactions checked per week.
- Failures prevented before signing, and fees saved.
- Failed transactions resolved by a one-tap fix.
- Explanation accuracy on the evaluation corpus, per release.
- Guard weekly active users; alerts acted on.

## 10. Risks and open questions

- **Partner adoption** is the main risk. Mitigation: zero-infrastructure fast
  path, one-line wallet adapter, and a named pilot wallet before phase 2.
- **False positives** erode trust. Mitigation: evidence on every finding,
  "block" reserved for high-precision rules, public evaluation numbers.
- **Catalog upkeep** across protocol upgrades. Mitigation: WASM-hash keyed
  entries, generic spec-based fallback, protocol teams as maintainers.
- **Engine cost** at scale. Mitigation: confirmed-transaction cache, fast path
  that skips the engine, self-hosting for large integrators.
- **Protocol churn**: the network moved from protocol 27 to 30 in one cycle.
  Mitigation: day-zero upgrade process and the golden replay suite.
- Open: mobile-first or web-first for Guard (this spec assumes web first);
  which wallet pilots; whether the catalog lives in this repository or its own.

## 11. Mapping to today's code

| Spec component | Exists today |
| --- | --- |
| Replay engine | `erst-sim` (protocol 30 default; protocol 29 sibling), `internal/simulator`, `internal/rpc` |
| Failure explanation | `erst explain`, `internal/decoder/suggestions.go`, `internal/heuristic` |
| Auth analysis | `erst auth-debug` (`internal/cmd/auth_analysis.go`), `internal/authtrace` |
| Contract spec decoding | `internal/abi`, explorer `src/lib/soroban.ts` |
| Health and TTL | explorer `src/lib/health.ts` |
| SEP-55 verification | explorer `src/lib/sep55.ts` |
| Hosted engine pattern | `playground-api` (Docker image, GHCR, Render) |
| Agent access | `erst mcp` |
| Deep links | `erst protocol:*`, `internal/deeplink` |
