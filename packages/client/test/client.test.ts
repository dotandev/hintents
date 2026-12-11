// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// Client tests with a scripted RPC: no network access.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { analyzeTransaction } from '@erstt/core';
import { ErstClient, RpcError } from '../src/index.js';

const coreTest = join(import.meta.dirname, '..', '..', 'core', 'test');
const fixture = JSON.parse(readFileSync(join(coreTest, 'fixtures', 'simulation-transfer-insufficient.json'), 'utf8'));
const corpus = gunzipSync(readFileSync(join(coreTest, 'corpus', 'mainnet.jsonl.gz'))).toString('utf8').trim().split('\n').map((l) => JSON.parse(l));

/** A fetch that answers JSON-RPC methods from a table and records the calls. */
function scripted(answers: Record<string, (params: any) => unknown>) {
  const calls: string[] = [];
  const fetchImpl = (async (_url: string, init: { body: string }) => {
    const { method, params } = JSON.parse(init.body);
    calls.push(method);
    const answer = answers[method];
    if (!answer) return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: `no ${method}` } }));
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: answer(params) }));
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

test('explainTransaction: a failed mainnet transaction gets a cause', async () => {
  const tx = corpus.find((t: any) => t.status === 'FAILED');
  const { fetchImpl } = scripted({ getTransaction: () => ({ status: 'FAILED', ...tx }), getLedgerEntries: () => ({ entries: [] }) });
  const client = new ErstClient({ network: 'mainnet', rpcUrl: 'http://localhost:8000', fetch: fetchImpl });
  const res = await client.explainTransaction(tx.hash);
  assert.equal(res.status, 'found');
  assert.equal(res.analysis?.outcome.kind, 'failure');
  assert.equal(res.analysis?.hash, tx.hash);
});

test('explainTransaction: not found reports the RPC retention window', async () => {
  const { fetchImpl } = scripted({ getTransaction: () => ({ status: 'NOT_FOUND', oldestLedger: 100, latestLedger: 220 }) });
  const client = new ErstClient({ network: 'mainnet', rpcUrl: 'http://localhost:8000', fetch: fetchImpl });
  const res = await client.explainTransaction('ab'.repeat(32));
  assert.equal(res.status, 'not_found');
  assert.deepEqual(res.retention, { oldestLedger: 100, latestLedger: 220 });
});

test('checkTransaction: simulates and explains before signing', async () => {
  const { fetchImpl, calls } = scripted({
    simulateTransaction: () => fixture.simulation,
    // The XLM contract is built in: no WASM, so no error names to fetch.
    getLedgerEntries: () => ({ entries: [] }),
  });
  const client = new ErstClient({ network: 'testnet', rpcUrl: 'http://localhost:8000', fetch: fetchImpl });
  const a = await client.checkTransaction(fixture.envelopeXdr);
  assert.equal(a.outcome.kind === 'failure' && a.outcome.cause.code, 'insufficient_balance');
  assert.ok(calls.includes('simulateTransaction'));
  assert.equal(a.findings?.[0]?.rule, 'outcome.will-fail');
  assert.equal(a.verdict, 'block');
});

test('rpc errors surface as RpcError with the method name', async () => {
  const { fetchImpl } = scripted({});
  const client = new ErstClient({ network: 'testnet', rpcUrl: 'http://localhost:8000', fetch: fetchImpl });
  await assert.rejects(client.rpc('getHealth'), (e: unknown) => e instanceof RpcError && /getHealth/.test(e.message));
});

test('a network without a default RPC needs rpcUrl', () => {
  assert.throws(() => new ErstClient({ network: 'localnet' }), /pass rpcUrl/);
});

test('explainTransaction(deep) attaches the engine replay for failures that need one', async () => {
  // A failure the fast path marks as needing a replay (an unnamed contract error).
  const tx = corpus.find((t: any) => {
    const a = analyzeTransaction(t);
    return a.outcome.kind === 'failure' && a.outcome.cause.deeperAnalysisAvailable;
  });
  assert.ok(tx, 'the corpus has a failure that needs a replay');
  const engineCalls: string[] = [];
  const fetchImpl = (async (url: string, init?: { body?: string }) => {
    if (String(url).startsWith('http://localhost:9000/v1/replay/')) {
      engineCalls.push(String(url));
      return new Response(JSON.stringify({ network: 'mainnet', hash: tx.hash, ledger: 1, on_chain_success: false, replay_status: 'error', faithful: true, error: 'Host(...)', duration_ms: 5, cached: false }));
    }
    const { method } = JSON.parse(init?.body ?? '{}');
    const result = method === 'getTransaction' ? { status: 'FAILED', ...tx } : { entries: [] };
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }));
  }) as unknown as typeof fetch;
  const client = new ErstClient({ network: 'mainnet', rpcUrl: 'http://localhost:8000', engineUrl: 'http://localhost:9000/', fetch: fetchImpl });
  const res = await client.explainTransaction(tx.hash, { deep: true });
  assert.equal(engineCalls.length, 1);
  assert.match(engineCalls[0] ?? '', /\/v1\/replay\/mainnet\/[0-9a-f]{64}$/);
  assert.equal(res.replay?.faithful, true);
});

test('explainTransaction(deep) skips the engine when the fast path explains it', async () => {
  const tx = corpus.find((t: any) => {
    const a = analyzeTransaction(t);
    return a.outcome.kind === 'failure' && !a.outcome.cause.deeperAnalysisAvailable;
  });
  let engineCalled = false;
  const fetchImpl = (async (url: string, init?: { body?: string }) => {
    if (String(url).includes(':9000')) engineCalled = true;
    const { method } = JSON.parse(init?.body ?? '{}');
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: method === 'getTransaction' ? { status: 'FAILED', ...tx } : { entries: [] } }));
  }) as unknown as typeof fetch;
  const client = new ErstClient({ network: 'mainnet', rpcUrl: 'http://localhost:8000', engineUrl: 'http://localhost:9000', fetch: fetchImpl });
  await client.explainTransaction(tx.hash, { deep: true });
  assert.equal(engineCalled, false);
});

test('replayTransaction needs an engine URL', async () => {
  const client = new ErstClient({ network: 'mainnet', rpcUrl: 'http://localhost:8000' });
  await assert.rejects(client.replayTransaction('ab'.repeat(32)), /engineUrl/);
});

test('the default fetch is bound to the global object (browsers reject a detached fetch)', async () => {
  const original = globalThis.fetch;
  let receiver: unknown = null;
  globalThis.fetch = function (this: unknown) {
    receiver = this;
    return Promise.resolve(new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { status: 'healthy' } })));
  } as typeof fetch;
  try {
    const client = new ErstClient({ network: 'testnet', rpcUrl: 'http://localhost:8000' });
    await client.rpc('getHealth');
    assert.equal(receiver, globalThis);
  } finally {
    globalThis.fetch = original;
  }
});

test('checkTransaction does not simulate classic envelopes (RPC cannot) and still runs the rules', async () => {
  const { Account, Keypair, Networks, Operation, TransactionBuilder } = await import('@stellar/stellar-sdk');
  const me = Keypair.random().publicKey();
  const xdr = new TransactionBuilder(new Account(me, '0'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.accountMerge({ destination: Keypair.random().publicKey() }))
    .setTimeout(0).build().toXDR();
  const { fetchImpl, calls } = scripted({ getLatestLedger: () => ({ sequence: 1000 }) });
  const client = new ErstClient({ network: 'testnet', rpcUrl: 'http://localhost:8000', fetch: fetchImpl });
  const a = await client.checkTransaction(xdr, { account: me });
  assert.ok(!calls.includes('simulateTransaction'));
  assert.equal(a.outcome.kind, 'unknown');
  assert.equal(a.findings?.[0]?.rule, 'account.merge');
  assert.equal(a.verdict, 'confirm');
});

/* ------------------------------------------------------------- fixes */

async function fixCase(cause: string, opts: { op?: 'pay-credit' | 'path-to-self'; feeStats?: unknown } = {}) {
  const { Account, Asset, Keypair, Networks, Operation, TransactionBuilder, xdr } = await import('@stellar/stellar-sdk');
  const { analyzeTransaction } = await import('@erstt/core');
  const me = Keypair.random().publicKey();
  const issuer = Keypair.random().publicKey();
  const usdc = new Asset('USDC', issuer);
  const op =
    opts.op === 'path-to-self'
      ? Operation.pathPaymentStrictSend({ sendAsset: Asset.native(), sendAmount: '10', destination: me, destAsset: usdc, destMin: '1' })
      : Operation.payment({ destination: Keypair.random().publicKey(), asset: opts.op === 'pay-credit' ? usdc : Asset.native(), amount: '5' });
  const envelopeXdr = new TransactionBuilder(new Account(me, '41'), { fee: '100', networkPassphrase: Networks.TESTNET }).addOperation(op).setTimeout(60).build().toXDR();
  // A TransactionResult with the requested failure.
  const opType = opts.op === 'path-to-self' ? 'path_payment_strict_send' : 'payment';
  const json = cause.startsWith('tx_') ? { fee_charged: '100', result: cause, ext: 'v0' } : { fee_charged: '100', result: { tx_failed: [{ op_inner: { [opType]: cause } }] }, ext: 'v0' };
  const resultXdr = xdr.TransactionResult.fromJson(json as never).toXdr('base64');
  const analysis = analyzeTransaction({ network: 'testnet', envelopeXdr, resultXdr });
  const account = xdr.LedgerEntryData.fromJson({
    account: { account_id: me, balance: '1000000000', seq_num: '500', num_sub_entries: 0, inflation_dest: null, flags: 0, home_domain: '', thresholds: '01000000', signers: [], ext: 'v0' },
  } as never).toXdr('base64');
  const { fetchImpl } = scripted({ getLedgerEntries: () => ({ entries: [{ xdr: account }] }), getFeeStats: () => opts.feeStats ?? {} });
  const client = new ErstClient({ network: 'testnet', rpcUrl: 'http://localhost:8000', fetch: fetchImpl });
  return { fix: await client.fixTransaction(envelopeXdr, analysis), me, TransactionBuilder, Networks };
}

test('fix: a stale sequence is rebuilt on the account\'s current sequence', async () => {
  const { fix, TransactionBuilder, Networks } = await fixCase('tx_bad_seq');
  assert.ok(fix.fixable);
  if (!fix.fixable) return;
  const tx = TransactionBuilder.fromXDR(fix.steps[0]!.xdr, Networks.TESTNET) as any;
  assert.equal(tx.sequence, '501');
  assert.equal(tx.signatures.length, 0, 'fixes are unsigned');
  assert.equal(fix.verified, false, 'classic fixes are not simulated');
});

test('fix: a low fee is raised to the network p90', async () => {
  const { fix, TransactionBuilder, Networks } = await fixCase('tx_insufficient_fee', { feeStats: { inclusionFee: { p90: '350' } } });
  assert.ok(fix.fixable);
  if (!fix.fixable) return;
  assert.equal((TransactionBuilder.fromXDR(fix.steps[0]!.xdr, Networks.TESTNET) as any).fee, '350');
  assert.match(fix.notes.join(' '), /350 stroops/);
});

test('fix: a path payment into an asset you have not added gets the trustline first', async () => {
  const { fix, TransactionBuilder, Networks } = await fixCase('no_trust', { op: 'path-to-self' });
  assert.ok(fix.fixable, fix.fixable ? '' : fix.reason);
  if (!fix.fixable) return;
  const ops = (TransactionBuilder.fromXDR(fix.steps[0]!.xdr, Networks.TESTNET) as any).operations.map((o: any) => o.type);
  assert.deepEqual(ops, ['changeTrust', 'pathPaymentStrictSend']);
});

test('fix: failures no transaction can fix say who has to act', async () => {
  const recipient = await fixCase('no_trust', { op: 'pay-credit' });
  assert.equal(recipient.fix.fixable, false);
  assert.match(!recipient.fix.fixable ? recipient.fix.reason : '', /recipient/i);
  const funds = await fixCase('underfunded');
  assert.equal(funds.fix.fixable, false);
  assert.match(!funds.fix.fixable ? funds.fix.reason : '', /Add funds/);
});

/* ---------------------------------------------------- wallet adapter */

async function reviewCase(fixtureName: string, opts: { approve?: boolean; autoApprove?: boolean; rpcDown?: boolean; failMode?: 'open' | 'closed' } = {}) {
  const { withErstReview } = await import('../src/index.js');
  const f = JSON.parse(readFileSync(join(coreTest, 'fixtures', `${fixtureName}.json`), 'utf8'));
  const { fetchImpl } = scripted(
    opts.rpcDown ? {} : { simulateTransaction: () => f.simulation, getLatestLedger: () => ({ sequence: 1000 }), getLedgerEntries: () => ({ entries: [] }) },
  );
  const client = new ErstClient({ network: 'testnet', rpcUrl: 'http://localhost:8000', fetch: fetchImpl });
  const signed: string[] = [];
  const reviewed: string[] = [];
  // Shaped like StellarWalletsKit v2: static-style object with other members.
  const kit = {
    name: 'kit',
    getAddress: async () => ({ address: f.from }),
    signTransaction: async (xdr: string, _opts?: Record<string, unknown>) => {
      signed.push(xdr);
      return { signedTxXdr: `signed:${xdr.slice(0, 8)}` };
    },
  };
  const guarded = withErstReview(kit, {
    client,
    review: async (a) => {
      reviewed.push(a.verdict ?? '?');
      return opts.approve ?? true;
    },
    autoApprove: opts.autoApprove,
    failMode: opts.failMode,
  });
  let error: Error | null = null;
  let result: { signedTxXdr: string } | null = null;
  try {
    result = await guarded.signTransaction(f.envelopeXdr, { networkPassphrase: 'Test SDF Network ; September 2015', address: f.from });
  } catch (e) {
    error = e as Error;
  }
  return { guarded, signed, reviewed, error, result, f };
}

test('wallet adapter: a transaction that would succeed is reviewed, then signed', async () => {
  const r = await reviewCase('simulation-transfer-ok');
  assert.deepEqual(r.reviewed, ['proceed']);
  assert.equal(r.signed.length, 1);
  assert.match(r.result?.signedTxXdr ?? '', /^signed:/);
  assert.equal((await r.guarded.getAddress()).address, r.f.from, 'other kit members pass through');
});

test('wallet adapter: autoApprove skips the review only for "proceed"', async () => {
  const r = await reviewCase('simulation-transfer-ok', { autoApprove: true });
  assert.deepEqual(r.reviewed, []);
  assert.equal(r.signed.length, 1);
});

test('wallet adapter: "block" never reaches the wallet, even if the review says yes', async () => {
  const r = await reviewCase('simulation-transfer-insufficient', { approve: true, autoApprove: true });
  assert.deepEqual(r.reviewed, ['block'], 'the user is shown why');
  assert.equal(r.signed.length, 0);
  assert.equal(r.error?.name, 'ErstBlockedError');
  assert.match(r.error?.message ?? '', /will fail/);
});

test('wallet adapter: declining in the review stops signing', async () => {
  const r = await reviewCase('simulation-transfer-ok', { approve: false });
  assert.equal(r.signed.length, 0);
  assert.equal(r.error?.name, 'ErstRejectedError');
});

test('wallet adapter: when the check cannot run, it fails closed by default', async () => {
  const closed = await reviewCase('simulation-transfer-ok', { rpcDown: true });
  assert.equal(closed.signed.length, 0);
  assert.match(closed.error?.message ?? '', /could not check/);
  const open = await reviewCase('simulation-transfer-ok', { rpcDown: true, failMode: 'open' });
  assert.equal(open.signed.length, 1);
});
