# @erstt/core

Explain any Stellar transaction, and check one before it is signed. Runs
locally: no network, no keys.

```ts
import { analyzeTransaction, analyzeSimulation, evaluateRisks, verdict } from '@erstt/core';

const analysis = analyzeTransaction({ network: 'mainnet', envelopeXdr, resultXdr, resultMetaXdr });
if (analysis.outcome.kind === 'failure') {
  const { title, message, action } = analysis.outcome.cause; // "Not enough funds", ..., "Add XLM ..."
}
analysis.effects;        // asset movements per account, from SEP-41 and CAP-67 events
analysis.authorizations; // who approves which contract calls

const findings = evaluateRisks(analysis, { account: userAddress });
verdict(findings);       // 'block' | 'confirm' | 'proceed'
```

- 31 failure causes with a user message, a next step and a developer description.
- 18 risk rules: predicted failures, account takeovers, authorizations that reach other contracts, unlimited approvals, look-alike recipients, unverified contracts and more.
- One result shape, `erst.analysis/1`, published as a JSON Schema in `schema/`.

Measured against a corpus of real mainnet and testnet transactions; see the
[repository](https://github.com/dotandev/hintents/tree/main/packages). For
fetching, simulating and one-tap fixes over Soroban RPC, use
[`@erstt/client`](https://www.npmjs.com/package/@erstt/client).
