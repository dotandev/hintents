// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { CAUSES, analyzeSimulation, computeEffects, formatAmount, normalizeEvent } from '../src/index.js';
import { fill } from '../src/taxonomy.js';

const fixture = (name: string) =>
  JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', `${name}.json`), 'utf8')) as {
    network: string;
    from: string;
    to: string;
    envelopeXdr: string;
    simulation: Parameters<typeof analyzeSimulation>[0]['simulation'];
  };

test('formatAmount groups digits and trims trailing zeros', () => {
  assert.equal(formatAmount('500000000', 7), '50');
  assert.equal(formatAmount('12345678901', 7), '1,234.5678901');
  assert.equal(formatAmount('-5', 7), '-0.0000005');
  assert.equal(formatAmount('0', 7), '0');
  assert.equal(formatAmount('170141183460469231731687303715884105727', 0), '170,141,183,460,469,231,731,687,303,715,884,105,727');
});

test('fill leaves no placeholders or stray spaces', () => {
  assert.equal(fill('The {role} account has not added {asset}.', { role: '', asset: 'USDC' }), 'The account has not added USDC.');
  assert.equal(fill('Error {error}{description}.', { error: '#3', description: '' }), 'Error #3.');
});

test('every cause has a title, message and action', () => {
  for (const [code, def] of Object.entries(CAUSES)) {
    assert.ok(def.title && def.message && def.action, code);
  }
});

test('pre-sign: an affordable transfer would succeed and shows both sides', () => {
  const f = fixture('simulation-transfer-ok');
  const a = analyzeSimulation({ network: f.network, envelopeXdr: f.envelopeXdr, simulation: f.simulation });
  assert.equal(a.source, 'simulation');
  assert.equal(a.outcome.kind, 'success');
  const mine = a.effects.find((e) => e.account === f.from);
  const theirs = a.effects.find((e) => e.account === f.to);
  assert.equal(mine?.display, '-50');
  assert.equal(theirs?.display, '50');
  assert.equal(mine?.asset.code, 'XLM');
  // The unsigned envelope has no auth entries; the simulation says who must sign.
  assert.equal(a.authorizations.length, 1);
  assert.equal(a.authorizations[0]?.signer, f.from);
  assert.equal(a.authorizations[0]?.root.function, 'transfer');
});

test('pre-sign: an unaffordable transfer would fail with "not enough funds"', () => {
  const f = fixture('simulation-transfer-insufficient');
  const a = analyzeSimulation({ network: f.network, envelopeXdr: f.envelopeXdr, simulation: f.simulation });
  assert.equal(a.outcome.kind, 'failure');
  if (a.outcome.kind !== 'failure') return;
  assert.equal(a.outcome.cause.code, 'insufficient_balance');
  assert.match(a.outcome.cause.message, /XLM/);
  assert.equal(a.outcome.cause.operationIndex, 0);
  assert.equal(a.effects.length, 0, 'a failed simulation moves nothing');
});

test('pre-sign: a restore preamble means archived data', () => {
  const f = fixture('simulation-transfer-ok');
  const a = analyzeSimulation({ network: f.network, envelopeXdr: f.envelopeXdr, simulation: { ...f.simulation, restorePreamble: { minResourceFee: '1000', transactionData: '' } } });
  assert.equal(a.outcome.kind === 'failure' && a.outcome.cause.code, 'entry_archived');
});

test('pre-sign: simulation error text is classified when there are no events', () => {
  const f = fixture('simulation-transfer-ok');
  const a = analyzeSimulation({ network: f.network, envelopeXdr: f.envelopeXdr, simulation: { error: 'HostError: Error(Budget, ExceededLimit)\n\nEvent log...' } });
  assert.equal(a.outcome.kind === 'failure' && a.outcome.cause.code, 'resource_limit_exceeded');
});

test('effects: CAP-67 transfers with a muxed amount map, mints and burns', () => {
  const ev = (topics: unknown[], data: unknown) =>
    normalizeEvent({ ext: 'v0', contract_id: 'CTOKEN', type: 'contract', body: { v0: { topics, data } } } as never);
  const A = { address: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF' };
  const B = { address: 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB' };
  const fx = computeEffects(
    [
      ev([{ symbol: 'transfer' }, A, B], { map: [{ key: { symbol: 'amount' }, val: { i128: '70' } }, { key: { symbol: 'to_muxed_id' }, val: { u64: '9' } }] }),
      ev([{ symbol: 'mint' }, A], { i128: '5' }),
      ev([{ symbol: 'burn' }, B], { i128: '20' }),
      ev([{ symbol: 'swap' }, A], { i128: '1' }),
    ],
    { CTOKEN: { code: 'TKN', decimals: 0 } },
  );
  const byAccount = Object.fromEntries(fx.effects.map((e) => [e.account, e.amount]));
  assert.equal(byAccount[A.address], '-65');
  assert.equal(byAccount[B.address], '50');
  assert.equal(fx.unrecognized, 1);
});

test('token calls on a known token read as plain words', () => {
  const f = fixture('simulation-transfer-ok');
  const a = analyzeSimulation({ network: f.network, envelopeXdr: f.envelopeXdr, simulation: f.simulation });
  assert.equal(a.operations[0]?.summary, `Send 50 XLM to ${f.to.slice(0, 4)}…${f.to.slice(-4)}`);
});

test('formatAmount stays linear on very long inputs', () => {
  const started = Date.now();
  const out = formatAmount('1'.repeat(50_000), 7);
  assert.ok(Date.now() - started < 200);
  assert.ok(out.includes(','));
  assert.equal(formatAmount('0000123', 2), '1.23');
});

test('results rejected at submission (bare result codes) are classified', async () => {
  const { analyzeTransaction } = await import('../src/index.js');
  const f = fixture('simulation-transfer-ok');
  // A real sendTransaction errorResultXdr from testnet: {"fee_charged":"100","result":"tx_bad_seq"}.
  const a = analyzeTransaction({ network: 'testnet', envelopeXdr: f.envelopeXdr, resultXdr: 'AAAAAAAAAGT////7AAAAAA==' });
  assert.equal(a.outcome.kind === 'failure' && a.outcome.cause.code, 'bad_sequence');
});
