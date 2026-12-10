// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// Client tests with a scripted RPC: no network access.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { analyzeTransaction } from '@erst/core';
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
