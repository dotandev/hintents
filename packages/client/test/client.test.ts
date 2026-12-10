// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// Client tests with a scripted RPC: no network access.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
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
  assert.equal(calls[0], 'simulateTransaction');
});

test('rpc errors surface as RpcError with the method name', async () => {
  const { fetchImpl } = scripted({});
  const client = new ErstClient({ network: 'testnet', rpcUrl: 'http://localhost:8000', fetch: fetchImpl });
  await assert.rejects(client.rpc('getHealth'), (e: unknown) => e instanceof RpcError && /getHealth/.test(e.message));
});

test('a network without a default RPC needs rpcUrl', () => {
  assert.throws(() => new ErstClient({ network: 'localnet' }), /pass rpcUrl/);
});
