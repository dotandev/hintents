# Erstt SDK (JavaScript)

Explain any Stellar transaction, and check one before it is signed.

| Package | What it does |
| --- | --- |
| [`@erstt/core`](core) | Analysis, local and synchronous: failure causes, asset movements, approvals, authorizations, fees. No network. |
| [`@erstt/client`](client) | The network side: fetches transactions, simulates envelopes and looks up contract error names and token metadata over Soroban RPC. |
| [`@erstt/react`](react) | Drop-in components: the pre-sign review (`SigningReview`), `TransactionView`, `Findings`, `FixPanel`, and hooks. |

The design is in [docs/ERST_SDK_SPEC.md](../docs/ERST_SDK_SPEC.md). This is phase 1 ("Explain").

## Quick start

```ts
import { ErstClient } from '@erstt/client';

const erst = new ErstClient({ network: 'mainnet' });

// After the fact: why did it fail?
const { analysis } = await erst.explainTransaction('d645…cfac7');
if (analysis?.outcome.kind === 'failure') {
  const { title, message, action } = analysis.outcome.cause;
  // "Contract CDL7…IGWA rejected the request"
  // "Contract CDL7…IGWA stopped with error PailMissing (#9)."
}

// Before signing: will it work, and what will it move?
const check = await erst.checkTransaction(unsignedEnvelopeXdr);
// check.outcome    -> success, or the cause it would fail with ("Not enough funds")
// check.effects    -> [-50 XLM from you, +50 XLM to them]
// check.authorizations -> who must sign, and for which calls
```

`checkTransaction` also runs the rules engine and returns `findings` (most
severe first, each with evidence and an action) and a `verdict`: `block`,
`confirm` or `proceed`. Pass what only your app knows to sharpen it:

```ts
const check = await erst.checkTransaction(envelopeXdr, {
  account: userAddress,              // whose approval matters
  knownAddresses: recentRecipients,  // look-alike and first-time recipients
  denylist: { [address]: 'reason' }, // blocks
  contracts: { [contractId]: { verifiedBuild: false, upgradeAuthority: { kind: 'single_key' } } },
});
if (check.verdict === 'block') { /* do not offer to sign */ }
```

There are 18 rules: predicted failure, closing an account, changes to who
controls an account, authorization that covers other contracts or moves your
tokens, long-lived authorizations, unlimited, long-lived and ordinary token
approvals, denylisted contracts and recipients, unverified, single-key
upgradeable and new contracts, look-alike and first-time recipients,
unrecognized events and high fee limits. A rule that lacks the facts it needs
stays silent. Only predicted failures and denylist hits block; on the
corpus, no real successful transaction asks for confirmation.

### Stellar Wallets Kit (and any compatible signer)

`withErstReview` puts the pre-sign check in front of anything with the Wallets
Kit shape, `signTransaction(xdr, { networkPassphrase, address })`. That covers
the kit's static v2 class, a v1 kit instance, or a wallet adapter of your own.
Erstt does not depend on the kit.

```tsx
import { StellarWalletsKit } from '@creit-tech/stellar-wallets-kit/sdk';
import { ErstClient, withErstReview } from '@erstt/client';
import { useReviewer } from '@erstt/react';

const erst = new ErstClient({ network: 'mainnet' });

function App() {
  const { review, dialog } = useReviewer(); // a modal with the review sheet
  const kit = useMemo(() => withErstReview(StellarWalletsKit, { client: erst, review }), [review]);
  // Use kit exactly like StellarWalletsKit: every signTransaction is checked first.
  return <>{dialog}<Wallet kit={kit} /></>;
}
```

The check runs for the signing `address`. A **block** verdict never reaches the
wallet (`ErstBlockedError`), even if the review approves. **confirm** needs the
user's acknowledgement, and declining throws `ErstRejectedError`. **proceed**
can skip the review with `autoApprove: true`. If the check cannot run, signing
is refused unless `failMode: 'open'`. All other kit methods pass through
unchanged.

### One-tap fixes

```ts
const fix = await erst.fixTransaction(envelopeXdr, analysis);
if (fix.fixable) {
  for (const step of fix.steps) await wallet.signAndSubmit(step.xdr); // unsigned, in order
} else {
  show(fix.reason); // e.g. "The recipient has not added this asset. They have to add it ..."
}
```

Fixes rebuild the failed operations on the account's current sequence number
with a fresh time window, then, depending on the cause: raise the fee to the
network's current 90th percentile, re-simulate for current resources and
footprint, restore archived data in a first transaction, or add the missing
trustline. Soroban fixes are simulated before they are offered (`verified`).
`scripts/fix-demo.ts` proves the flow on testnet: it submits transactions the
network rejects, signs the fixes with a throwaway key, and confirms they land.

Every result is an `erst.analysis/1` object, described by
[`core/schema/analysis.schema.json`](core/schema/analysis.schema.json).

## How good is it

`@erstt/core` is measured against a corpus of real mainnet and testnet
transactions in `core/test/corpus` (365 today: 310 failures sampled across
result codes and contracts, 55 token-moving successes). On every change, CI
checks that:

- every transaction analyzes, with the outcome the network recorded;
- each failure keeps its reviewed cause (`expected.json`);
- for successful transactions, the computed asset movements equal the balance
  changes the ledger recorded for XLM, trustlines and Stellar Asset Contract
  balances (a differential check, not a self-consistency check);
- every analysis validates against the published JSON Schema.

Run `npm run evaluate` for the numbers: share of failures with a specific
cause, causes by frequency, and analysis time per transaction.

## Develop

```sh
cd packages
npm install
npm test          # builds @erstt/core, then tests both packages
npm run evaluate  # the evaluation report

# Grow the corpus (network access):
cd client
npx tsx scripts/collect-corpus.ts mainnet 120 40
SOROBAN_ONLY=1 npx tsx scripts/collect-corpus.ts testnet 40 0 300
cd ../core && npx tsx test/evaluate.ts            # review the causes it prints
npx tsx test/evaluate.ts --update                  # then record them as golden

# Live demos:
cd ../client
npx tsx scripts/explain.ts mainnet <tx-hash>
npx tsx scripts/check-demo.ts                      # pre-sign check on testnet
```

## Erstt Guard

[`guard/`](guard) is the consumer app built on these packages: paste a
transaction hash to see what it did and why it failed, or paste an unsigned
transaction to check it before signing. It is a static Next.js site; every
lookup runs in the browser against public Soroban RPC, and it never asks for
keys or signs anything.

```sh
cd packages
npm run build -w @erstt/core && npm run build -w @erstt/client
npm run dev -w @erstt/guard        # http://localhost:3005
npm run build -w @erstt/guard      # static site in guard/out
```

Set `NEXT_PUBLIC_ERST_ENGINE_URL` to an `erst serve` endpoint to add full
replays to the developer view for failures the fast path cannot fully explain.

Deploying on Vercel: create a project with root directory `packages/guard`.
`guard/vercel.json` installs the workspace, builds the SDK packages first and
serves `out/`.

## Publishing to npm

`.github/workflows/sdk-publish.yml` publishes `@erstt/core`, `@erstt/client`
and `@erstt/react` with provenance. Bump the versions (and the packages'
dependencies on each other), merge, and push a tag `sdk-vX.Y.Z`; the
workflow refuses a tag that does not match the package versions and skips
versions already on npm, so a failed run can simply be re-run. Running it by
hand defaults to a dry run that only packs.

It authenticates with npm trusted publishing: each package on npmjs.com
(Settings, Trusted publishing) trusts GitHub Actions, repository
`dotandev/hintents`, workflow `sdk-publish.yml`. No npm token is stored. An
`NPM_TOKEN` secret is used only as a fallback for a package without a
trusted publisher.

## Hosting the engine API

`deploy/engine/Dockerfile` runs the released CLI image as `erst serve`, and
`render.yaml` defines it as the `erst-engine` service. Point clients at it with
`engineUrl`, and Guard with `NEXT_PUBLIC_ERST_ENGINE_URL`.
