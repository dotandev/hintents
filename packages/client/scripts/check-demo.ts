// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// Live demo of the pre-sign check on testnet: funds a throwaway account with
// Friendbot, builds a transfer of more XLM than it holds, and checks it before
// signing. Usage: tsx scripts/check-demo.ts
import { Address, Asset, Keypair, Networks, Operation, TransactionBuilder, nativeToScVal, Account } from '@stellar/stellar-sdk';
import { ErstClient } from '../src/index.js';

const client = new ErstClient({ network: 'testnet' });
const me = Keypair.random();
const res = await fetch(`https://friendbot.stellar.org/?addr=${me.publicKey()}`);
if (!res.ok) throw new Error(`friendbot: HTTP ${res.status}`);

const xlm = Asset.native().contractId(Networks.TESTNET);
const recipient = Keypair.random().publicKey();
const build = (stroops: bigint) =>
  new TransactionBuilder(new Account(me.publicKey(), '0'), { fee: '1000000', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.invokeContractFunction({
      contract: xlm,
      function: 'transfer',
      args: [new Address(me.publicKey()).toScVal(), new Address(recipient).toScVal(), nativeToScVal(stroops, { type: 'i128' })],
    }))
    .setTimeout(300)
    .build()
    .toXDR();

for (const [label, amount] of [['50 XLM (affordable)', 500_000_000n], ['1,000,000 XLM (more than it holds)', 10_000_000_000_000n]] as const) {
  const a = await client.checkTransaction(build(amount));
  console.log(`\n== ${label}`);
  const o = a.outcome;
  console.log('outcome:', o.kind === 'success' ? 'would succeed' : o.kind === 'failure' ? `would FAIL: ${o.cause.title} - ${o.cause.message} -> ${o.cause.action}` : `not simulated: ${o.reason}`);
  console.log('verdict:', a.verdict, (a.findings ?? []).map((f) => `[${f.severity}] ${f.title}`).join('; '));
  if (a.outcome.kind === 'failure') console.log('developer:', a.outcome.cause.developer);
  for (const e of a.effects) console.log(`effect: ${e.account.slice(0, 6)}… ${e.display ?? e.amount} ${e.asset.code}`);
  console.log('authorizations:', a.authorizations.map((g) => `${g.signer.slice(0, 6)}… -> ${g.root.function} (${g.callCount} call)`).join(', ') || 'none in the unsigned envelope');
}
