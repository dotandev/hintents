# @erstt/react

Drop-in React components for the Erstt SDK: the review a wallet shows before
signing, failure explanations, and one-tap fixes for Stellar transactions.

```tsx
import { ErstClient } from '@erstt/client';
import { SigningReview } from '@erstt/react';
import '@erstt/react/styles.css';

const erst = new ErstClient({ network: 'mainnet' });

<SigningReview
  client={erst}
  envelopeXdr={unsignedXdr}
  context={riskContext /* memoized: { account, knownAddresses, denylist, contracts } */}
  onApprove={() => wallet.signAndSubmit(unsignedXdr)}
  onReject={close}
/>;
```

`SigningReview` runs the check and enforces its verdict: **block** removes the
sign button, **confirm** requires an explicit acknowledgement, **proceed**
signs directly. If the check cannot run, signing is disabled unless you pass
`failMode="open"`.

| Export | What it is |
| --- | --- |
| `SigningReview` | The pre-sign sheet: check, review, verdict-aware buttons |
| `TransactionView` | Any analysis: outcome and next step, findings, what moves, steps, approvals, fees, developer details |
| `Findings` | The rules engine's findings with evidence |
| `FixPanel` | "Fix it": builds corrected transactions; pass `onSign` to sign in your wallet, or it offers SEP-7 links |
| `ReviewSheet` | The review for an analysis you already have, with verdict-aware buttons |
| `useReviewer` | The `review` function for `withErstReview` (Stellar Wallets Kit), shown as a modal dialog |
| `useTransactionCheck`, `useExplanation` | The hooks behind them |

Theme with the `--erst-*` custom properties in `styles.css` (colours, radius,
mono font). Light and dark follow `prefers-color-scheme` unless you set them.
[Erstt Guard](https://github.com/dotandev/hintents/tree/main/packages/guard)
is built with these components.
