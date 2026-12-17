# @erstt/client

The network side of the Erstt SDK: fetch, simulate, explain and fix Stellar
transactions over Soroban RPC. Works in browsers and Node.

```ts
import { ErstClient } from '@erstt/client';

const erst = new ErstClient({ network: 'mainnet' });

const { analysis } = await erst.explainTransaction(hash);        // why it failed, what it did
const check = await erst.checkTransaction(unsignedXdr, { account }); // before signing
check.verdict;   // 'block' | 'confirm' | 'proceed'
check.findings;  // risk findings with evidence

const fix = await erst.fixTransaction(failedXdr, analysis);       // one-tap fix, unsigned
```

Wrap a Stellar Wallets Kit (or any signer with its `signTransaction` shape)
with `withErstReview(kit, { client, review })` and every signature is checked
first; see the [packages README](https://github.com/dotandev/hintents/tree/main/packages).

Contract errors are named from each contract's own spec, and token symbols
come from SEP-41 metadata. The SDK never signs and never holds keys.

Built on [`@erstt/core`](https://www.npmjs.com/package/@erstt/core).
Documentation: [docs.erstt.xyz](https://docs.erstt.xyz).
