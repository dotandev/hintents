// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// End-to-end check of one-tap fixes on testnet: submit a transaction that the
// network rejects, ask Erstt for the fix, sign the fix with the same throwaway
// key, submit it, and confirm it lands. Uses Friendbot-funded accounts only.
//
// Usage: tsx scripts/fix-demo.ts

import { analyzeTransaction } from '@erstt/core';
import { Account, Address, Asset, Keypair, Networks, Operation, TransactionBuilder, nativeToScVal, rpc } from '@stellar/stellar-sdk';
import { ErstClient } from '../src/index.js';

const client = new ErstClient({ network: 'testnet' });
const server = new rpc.Server('https://soroban-testnet.stellar.org');
const fund = async (k: Keypair) => {
  const r = await fetch(`https://friendbot.stellar.org/?addr=${k.publicKey()}`);
  if (!r.ok) throw new Error(`friendbot ${r.status}`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function submit(xdrB64: string, signer: Keypair) {
  const tx = TransactionBuilder.fromXDR(xdrB64, Networks.TESTNET);
  tx.sign(signer);
  const sent = await server.sendTransaction(tx);
  if (sent.status === 'ERROR') return { status: 'ERROR' as const, hash: sent.hash, envelopeXdr: tx.toXDR(), resultXdr: sent.errorResult?.toXDR('base64') ?? '' };
  for (let i = 0; i < 30; i++) {
    const got = await server.getTransaction(sent.hash);
    if (got.status !== 'NOT_FOUND') return { status: got.status, hash: sent.hash, envelopeXdr: tx.toXDR(), resultXdr: '' };
    await sleep(1000);
  }
  return { status: 'TIMEOUT' as const, hash: sent.hash, envelopeXdr: tx.toXDR(), resultXdr: '' };
}

async function scenario(name: string, build: (stale: Account) => Promise<string>, signer: Keypair) {
  console.log(`\n== ${name}`);
  // A stale sequence number: the network rejects it before applying it.
  const first = await submit(await build(new Account(signer.publicKey(), '1')), signer);
  console.log(`submitted with a stale sequence: ${first.status}`);
  if (first.status !== 'ERROR') throw new Error('expected the network to reject the stale transaction');

  const analysis = analyzeTransaction({ network: 'testnet', envelopeXdr: first.envelopeXdr, resultXdr: first.resultXdr });
  const cause = analysis.outcome.kind === 'failure' ? analysis.outcome.cause : null;
  console.log(`Erstt: ${cause?.title} (${cause?.code})`);

  const fix = await client.fixTransaction(first.envelopeXdr, analysis);
  if (!fix.fixable) throw new Error(`no fix: ${fix.reason}`);
  console.log(`fix: ${fix.title}, ${fix.steps.length} step(s), pre-checked by simulation: ${fix.verified}`);
  for (const n of fix.notes) console.log(`  note: ${n}`);

  for (const step of fix.steps) {
    const res = await submit(step.xdr, signer);
    console.log(`  ${step.purpose}: ${res.status} ${res.hash}`);
    if (res.status !== 'SUCCESS') throw new Error(`fix step failed: ${res.status}`);
  }
}

const alice = Keypair.random();
const bob = Keypair.random();
await Promise.all([fund(alice), fund(bob)]);
const xlm = Asset.native().contractId(Networks.TESTNET);

await scenario('Contract call (XLM token transfer) with a stale sequence number', async (stale) => {
  const draft = new TransactionBuilder(stale, { fee: '100000', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.invokeContractFunction({
      contract: xlm,
      function: 'transfer',
      args: [new Address(alice.publicKey()).toScVal(), new Address(bob.publicKey()).toScVal(), nativeToScVal(10_000_000n, { type: 'i128' })],
    }))
    .setTimeout(300)
    .build();
  return (await server.prepareTransaction(draft)).toXDR();
}, alice);

await scenario('Classic payment with a stale sequence number', async (stale) =>
  new TransactionBuilder(stale, { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: bob.publicKey(), asset: Asset.native(), amount: '1' }))
    .setTimeout(300)
    .build()
    .toXDR(), alice);

console.log('\nAll fixes landed on testnet.');
