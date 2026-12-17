# Erstt threat model

This covers the parts of Erstt that sit in front of a user's signature or run
on Erstt's servers:
- the SDK (`@erstt/core`, `@erstt/client`, `@erstt/react`);
- Erstt Guard;
- the engine API;
- the playground API;
- the release pipeline.

The components are described in [PLATFORM_ARCHITECTURE.md](PLATFORM_ARCHITECTURE.md).
Report vulnerabilities as described in [SECURITY.md](../SECURITY.md).

## What Erstt is, and is not

Erstt is an **advisory layer**. It reads public ledger data, simulates, and
tells the user what a transaction will do and what looks risky. It never holds
keys, never signs and never submits. A **proceed** verdict means the rules found
nothing; it is not a guarantee that a transaction is safe. The user interface
says so ("Nothing here needs your attention, but it is worth a glance").

## Assets

| Asset | Why it matters |
|---|---|
| The user's decision to sign | The thing Erstt protects. A wrong "proceed" can cost funds; a wrong "block" costs trust and makes users ignore warnings. |
| Integrity of the verdict | Apps and wallets enforce it, so tampering with inputs or code changes what users are allowed to sign. |
| The published npm packages | Code that runs inside wallets. |
| Hosted service availability | Guard's developer view and the playground depend on them. |
| Build servers | The playground compiles code submitted by strangers. |

## Actors

- **Malicious dapp:** builds a transaction that drains funds, grants an
  unlimited approval or changes account control, and wants it to look harmless.
- **Malicious or compromised RPC:** returns false simulation results or ledger
  data.
- **Address poisoner:** plants lookalike addresses in the user's history.
- **Abusive client:** floods the engine or playground, or submits code designed
  to read or break the build server.
- **Supply-chain attacker:** publishes a tampered package or a malicious
  dependency.

## Trust boundaries

1. **Dapp to wallet.** The envelope is attacker-controlled input.
2. **SDK to Soroban RPC.** The SDK trusts the configured RPC's answers.
3. **Browser to engine API and playground API.** These are public and
   unauthenticated.
4. **CI to npm.** Whatever publishes is what wallets run.

## Threats and mitigations

| # | Threat | Mitigation in place | Residual risk and plan |
|---|---|---|---|
| T1 | A dapp shows one transaction and has a different one signed. | `withErstReview` checks the exact XDR passed to `signTransaction`, then hands the same string to the wallet. | None within the adapter. A wallet that signs outside the wrapped signer is not covered; the integration guide says to wrap the only signer. |
| T2 | A transaction hides a drain or approval behind a harmless-looking call. | Rules read effects and authorizations from simulation, not from the dapp's description: `auth.token-movement`, `approval.unlimited`, `approval.long-lived`, `account.control-change`, `account.merge`, `effects.unrecognized`. | Rules cover known patterns. New patterns are added to the corpus and rules; each release reports accuracy against the corpus. |
| T3 | Address poisoning. | `address.lookalike` compares the recipient with the app's known addresses. `address.first-time` flags new recipients. | Depends on the app passing address history in the rule context. The guide shows how. |
| T4 | State changes between check and execution (a contract upgrade, a price move). | Simulation is fresh at check time. `contract.single-key-upgrade` flags contracts one key can replace. Fixes set a five-minute validity window. | Inherent to any pre-sign check. Planned: re-check on submit when the check is older than a threshold. |
| T5 | A malicious or faulty RPC returns false results. | Apps choose their RPC endpoint. A check that cannot run refuses by default (`failMode: 'closed'`). Fixes are re-simulated before they are offered. | The SDK trusts one RPC. Planned (tranche 2): optional cross-checking against a second endpoint for high-value transactions. |
| T6 | A classic (non-Soroban) transaction cannot be simulated. | The outcome is reported as unknown, never guessed. Rules still run on the decoded envelope. | Effects of classic operations are derived from the envelope, so path payments show limits rather than exact amounts. |
| T7 | Rule noise trains users to click through. | Corpus tests in CI: real successful transactions asking for confirmation stay under 5%, and no real transaction is blocked without a denylist. | Measured each release. A false-positive budget is part of the tranche targets. |
| T8 | A fix makes things worse. | Fixes are unsigned, shown in full by the wallet, re-simulated when possible, and never offered for failures only someone else can fix. A missing trustline is added only for the user's own account. | Classic fixes cannot be simulated; the UI says "Built, but not simulated". |
| T9 | Denial of service on the engine API. | Per-client rate limit (30 per minute) and 2 concurrent replays, with identical requests sharing one replay. A 90-second timeout per request and a bounded LRU cache. CORS is set by the operator. | The fixed-window limiter is per instance; a CDN in front is planned before heavy traffic. |
| T10 | Server-side request forgery through the engine. | RPC endpoints are fixed by operator flags; requests only choose the network name and transaction hash. | None known. |
| T11 | Submitted code reads secrets or the file system of the playground build server. | One `lib.rs` file against a fixed `Cargo.toml` and lock file. Builds run offline and locked, with no build scripts from the user. Macros that read files or the environment (`include!`, `include_str!`, `include_bytes!`, `env!`, `option_env!`, `contractfile!`) are rejected. Builds run as a non-root user with a minimal environment. Time, output and size limits apply, and build slots and queue are bounded. | Compiler or dependency bugs. The service holds no secrets, and the container is disposable. |
| T12 | A tampered npm package. | Published only from GitHub Actions on a tag matching the package versions, with npm provenance (SLSA). Trusted publishing replaces the stored token, and action SHAs are pinned. | Provenance can be verified with `npm audit signatures`. A maintainer account takeover is mitigated by 2FA, and tokens are disallowed once trusted publishing is set. |
| T13 | A malicious dependency. | Dependency review on pull requests, a weekly dependency audit, `govulncheck` and `cargo audit` in CI, and CodeQL. | Advisory-based checks only catch known issues. |
| T14 | Cross-site scripting in Guard through decoded data (memos, contract strings). | React escapes all rendered text. No `dangerouslySetInnerHTML` on decoded data. Links built from data are encoded. | Reviewed on each component change. |

## Privacy

Erstt stores no accounts, keys, signatures or personal data. The engine caches
replays of confirmed transactions, which are public. Guard sets no cookies and
loads no analytics. The RPC provider an app configures can see which
transactions are checked. Apps that care can point the SDK at their own RPC.

## Monitoring plan

| Signal | Source | Action |
|---|---|---|
| Engine and playground health | Render health checks on `/v1/health` and `/api/health` | Automatic restart; an alert to the maintainers on repeated failure. |
| Replay faithfulness | The engine reports when a replay does not reproduce the network result | Counted per day. A rise points to a host or protocol change, which is investigated and added to the corpus. |
| Error and rate-limit responses | Engine and playground logs (status codes, no request bodies) | Review weekly; tune limits. |
| Analysis accuracy | Corpus tests on every change; corpus refreshed from the network | A release is blocked if accuracy or noise targets regress. |
| Protocol upgrades | Stellar protocol announcements and testnet | Corpus samples from the new protocol before mainnet activation. |
| Dependencies | Weekly audit, `govulncheck`, `cargo audit`, CodeQL | Patch releases for vulnerable dependencies. |
| Package integrity | npm provenance on every version | Verified after each release. |

## Incident response

1. **Triage** reports to the security contact in `SECURITY.md`.
2. **For a false "proceed" on a harmful pattern:** add the transaction to the
   corpus, ship a rule fix as a patch release, and tell integrators through
   the release notes.
3. **For a compromised package:** deprecate the version on npm, publish a fixed
   version from CI, and post an advisory on GitHub.
4. **For a hosted service compromise:** take the service down (Guard keeps
   working without the engine), rotate any credentials, and redeploy from a
   clean image.
