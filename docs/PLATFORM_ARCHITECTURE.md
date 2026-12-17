# Erstt platform architecture

Erstt explains Stellar transactions in plain language, checks them before they
are signed, and builds fixes for the ones that fail. This document covers the
whole platform: the SDK that wallets and apps embed, the consumer app built on
it, the hosted services, and the CLI and simulator underneath. For the CLI's
internals, see [ARCHITECTURE.md](ARCHITECTURE.md); for the SDK's API, see
[ERST_SDK_SPEC.md](ERST_SDK_SPEC.md). Security is covered in
[THREAT_MODEL.md](THREAT_MODEL.md).

## Components

```mermaid
graph LR
  subgraph Client["In the user's browser or app"]
    W["Wallet or dapp"]
    R["@erstt/react<br/>pre-sign review, components"]
    C["@erstt/client<br/>RPC, check, fix, signer adapter"]
    K["@erstt/core<br/>analysis, causes, rules"]
    G["Erstt Guard<br/>(static Next.js app)"]
  end
  subgraph Hosted["Hosted by Erstt"]
    E["Engine API<br/>erst serve"]
    P["Playground API<br/>compile and simulate"]
  end
  subgraph Stellar["Stellar network"]
    RPC["Soroban RPC"]
  end
  subgraph Local["On a developer's machine"]
    CLI["erst CLI (Go)"]
    SIM["erst-sim (Rust, Soroban host)"]
  end
  W --> R --> C --> K
  G --> R
  C -->|simulate, read, submit nothing| RPC
  C -->|optional deep replay| E
  E --> SIM
  E --> RPC
  CLI --> SIM
  CLI --> RPC
  P --> SIM
```

| Component | Language | Where it runs | What it does |
|---|---|---|---|
| `@erstt/core` | TypeScript | Anywhere (no I/O) | Decodes envelopes, results and meta into a `TransactionAnalysis`: outcome, cause, what moves, steps, approvals, authorizations, fees. Runs the 18 risk rules and returns a verdict. |
| `@erstt/client` | TypeScript | Browser or Node | Talks to Soroban RPC: `explainTransaction`, `checkTransaction`, `fixTransaction`. Wraps a Stellar Wallets Kit signer with `withErstReview`. |
| `@erstt/react` | TypeScript, React | Browser | `SigningReview` and `ReviewSheet` enforce the verdict; `TransactionView`, `Findings` and `FixPanel` render the analysis. |
| Erstt Guard | Next.js (static export) | Browser, served from a CDN | The consumer app: look up any transaction, check one before signing, and a wallet demo. No backend of its own. |
| Engine API (`erst serve`) | Go | Render (Docker) | Replays a confirmed transaction in the Stellar host for the developer view, and caches the result. |
| Playground API | TypeScript, Node | Render (image built by GitHub Actions) | Compiles a submitted Soroban contract and simulates it, for the browser playground. |
| `erst` CLI | Go | Developer machine | Replays failed transactions locally, maps errors to Rust source lines, profiles, and more. |
| `erst-sim` | Rust | Inside the CLI, engine and playground | Runs transactions in the real Soroban host with recorded ledger state. |

All three packages are published to npm with SLSA provenance by
`.github/workflows/sdk-publish.yml`.

## How a pre-sign check works

1. **The app hands over the unsigned envelope.** Either it renders
   `SigningReview` itself, or it wraps its Wallets Kit signer with
   `withErstReview`, so every `signTransaction` call is checked first.
2. **The client simulates it.** `checkTransaction` sends a Soroban envelope to
   `simulateTransaction`. Classic envelopes cannot be simulated; they are
   decoded with `analyzeEnvelope` and the outcome is reported as unknown
   rather than guessed.
3. **The core analyses it.**
   - **Outcome:** `analyzeSimulation` turns the result, events and auth
     entries into the same `TransactionAnalysis` shape a confirmed
     transaction gets.
   - **Cause:** a failure maps to one of the causes in `taxonomy.ts`, with a
     title, a message and an action.
4. **The rules run.** `evaluateRisks` applies 18 rules to the analysis plus
   the app's context (the user's address, address history, denylists, known
   contracts):
   - unlimited or long-lived approvals;
   - control changes;
   - lookalike addresses;
   - unexpected token movement under an authorization;
   - and others.

   `verdict` reduces the findings to **block**, **confirm** or **proceed**.
5. **The review enforces the verdict.**
   - **block:** offers only Close.
   - **confirm:** needs an explicit acknowledgement.
   - **proceed:** signs directly.

   If the check itself cannot run, the default is to refuse (`failMode:
   'closed'`).
6. **The wallet signs.** Erstt never sees a key and never signs. The adapter
   passes the same XDR it checked to the wallet's `signTransaction`.

## How a fix works

`fixTransaction` handles failures that have a mechanical fix:
- a stale sequence number or time bounds;
- a fee below the network's current rate;
- resources or a footprint that are out of date;
- archived contract data;
- the user's own missing trustline.

It rebuilds the transaction from the inner envelope and fetches the account's
current sequence. A Soroban transaction is then re-simulated and assembled. If
data has been archived, a restore transaction is added first. Each step comes
back **unsigned**, as XDR plus a SEP-7 link, for the wallet to show and the user
to sign.

Failures that only someone else can fix get a plain statement of who has to act
instead. Examples are a recipient's missing trustline or an issuer's
authorization.

## How a confirmed transaction is explained

`explainTransaction(hash)` reads the transaction with `getTransaction` and
decodes its result and meta (including `TransactionMeta` v4, with per-operation
and fee events). It returns the same analysis. With `deep: true` the client also
asks the engine API for a full replay in the Stellar host. The developer view
uses that replay, and flags it when the replay did not reproduce the network
result.

## Hosted services

**Engine API.** `GET /v1/replay/{network}/{hash}` and `GET /v1/health`.

| Limit | Value | Flag or field |
|---|---|---|
| Concurrent replays | 2 | `--max-concurrent` |
| Cached results (LRU, in memory) | 512 | `--cache-size` |
| Requests per client per minute | 30 | `--rate-limit` |
| Time per request | 90 s | `RequestTimeout` |

- **Concurrency:** identical requests in flight share one replay.
- **Caching:** confirmed transactions never change, so results are also
  cached for a day by browsers and CDNs.
- **Configuration:** CORS origins and the RPC endpoint for each network are
  set by the operator, never by the request.

**Playground API.** Compiles one submitted `lib.rs` against a fixed `Cargo.toml`
and lock file, offline, as a non-root user.
- **Source policy:** macros that read the build server's files or environment
  (`include!`, `include_str!`, `env!` and similar) are rejected before
  compiling.
- **Bounds:** compile and run time, output size, WASM size, build slots and
  queue length.

**Guard** is a static export with no server of its own. It needs only a Soroban
RPC endpoint and, for the developer view, the engine API URL.

## Data and state

| Store | Holds | Lifetime |
|---|---|---|
| Engine LRU cache | Replay results for confirmed transactions (public data) | Until evicted or restarted |
| Playground workspaces | One submitted source file and its build output | Overwritten by the next build in that slot |
| SDK | The analysis it returns; no persistence | The caller's |
| Guard | URL parameters only; no accounts, cookies or analytics | The page view |

Erstt stores no user accounts, keys, signatures or personal data. Everything it
reads (transactions, ledger entries, contract specs) is public ledger data.

## Quality evidence

`packages/core/test` runs the analysis against a corpus of 972 real mainnet and
testnet transactions on every change. CI fails if any of the following is not
met:
- each transaction's outcome matches what the network recorded (972/972);
- each failure keeps its reviewed cause (817/817 with a specific cause);
- computed balance changes match the ledger's own changes;
- real successful transactions asking for confirmation stay under 5%;
- no real transaction is blocked without a denylist.

## Release and supply chain

- **npm:** packages are published from a tagged commit by GitHub Actions, with
  npm provenance; trusted publishing removes the stored token.
- **CLI:** released as binaries and a container image (`ghcr.io/dotandev/hintents`).
- **Checks on every change:** pinned action SHAs, dependency review,
  `govulncheck`, `cargo audit`, CodeQL and license headers. A dependency
  audit also runs every week.
