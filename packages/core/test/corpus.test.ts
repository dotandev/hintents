// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// Corpus tests: every real transaction must analyze without error, keep its
// golden cause, and (for successes) produce asset movements that agree with
// the balance changes the ledger actually recorded.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { analyzeTransaction, type TransactionAnalysis } from '../src/index.js';
import { arm, arr, decode, obj, scAddress, scInt, scSymbol, str, type Json } from '../src/xdr.js';
import { corpusDir, loadCorpus, type CorpusEntry } from './corpus.js';
import { expectedFor, type Expected } from './evaluate.js';

const corpus = loadCorpus();
const expected = JSON.parse(readFileSync(join(corpusDir, 'expected.json'), 'utf8')) as Record<string, Expected>;

test('the corpus is large enough to mean something', () => {
  assert.ok(corpus.length >= 300, `corpus has ${corpus.length} transactions`);
  assert.ok(corpus.filter((t) => t.status === 'FAILED').length >= 200);
  assert.ok(corpus.filter((t) => t.status === 'SUCCESS').length >= 40);
});

test('every transaction analyzes, with the outcome the network recorded', () => {
  for (const tx of corpus) {
    const a = analyzeTransaction(tx);
    assert.equal(a.schema, 'erst.analysis/1');
    assert.equal(a.outcome.kind === 'failure', tx.status === 'FAILED', `${tx.hash}: outcome disagrees with status ${tx.status}`);
    for (const e of a.effects) assert.doesNotThrow(() => BigInt(e.amount), `${tx.hash}: bad amount ${e.amount}`);
    if (a.outcome.kind === 'failure') {
      const c = a.outcome.cause;
      assert.ok(c.title && c.message && c.action && c.developer, `${tx.hash}: incomplete cause`);
      assert.ok(!/\{\w+\}/.test(c.title + c.message + c.action), `${tx.hash}: unfilled placeholder in "${c.message}"`);
    }
  }
});

test('causes match the reviewed golden set', () => {
  const drift: string[] = [];
  for (const tx of corpus) {
    const key = `${tx.network}:${tx.hash}`;
    const want = expected[key];
    if (!want) continue;
    const got = expectedFor(analyzeTransaction(tx));
    if (JSON.stringify(got) !== JSON.stringify(want)) drift.push(`${key}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
  }
  assert.deepEqual(drift, [], `cause drift (run test/evaluate.ts --update after reviewing):\n${drift.join('\n')}`);
});

/* ------------------------------------------------- differential check */

/** Balance changes the ledger recorded: account XLM, trustlines, and SAC balances held by contracts. */
function ledgerDeltas(tx: CorpusEntry): Map<string, bigint> {
  const meta = obj(arm(decode('TransactionMeta', tx.resultMetaXdr ?? ''))[1]);
  const changes: Json[] = [...arr(meta.tx_changes_before), ...arr(meta.operations).flatMap((o) => arr(obj(o).changes)), ...arr(meta.tx_changes_after)];
  const first = new Map<string, bigint>();
  const last = new Map<string, bigint>();
  const see = (key: string | null, balance: bigint, kind: string) => {
    if (!key) return;
    if (!first.has(key)) first.set(key, kind === 'created' ? 0n : balance);
    last.set(key, kind === 'removed' ? 0n : balance);
  };
  for (const ch of changes) {
    const [kind, body] = arm(ch);
    const data = kind === 'removed' ? null : obj(obj(body).data);
    if (!data) continue;
    const [type, entry] = arm(data);
    const e = obj(entry);
    if (type === 'account') see(`${str(e.account_id)}|XLM`, BigInt(str(e.balance) ?? '0'), kind);
    if (type === 'trustline') {
      const [ak, ab] = arm(e.asset);
      if (ak === 'credit_alphanum4' || ak === 'credit_alphanum12') {
        const a = obj(ab);
        see(`${str(e.account_id)}|${str(a.asset_code)}:${str(a.issuer)}`, BigInt(str(e.balance) ?? '0'), kind);
      }
    }
    if (type === 'contract_data') {
      // SAC balances held by contracts: key [Balance, address], value { amount, ... }.
      const key = arr(obj(e.key).vec);
      if (scSymbol(key[0]) === 'Balance') {
        const holder = scAddress(key[1]);
        const amount = arr(obj(e.val).map).map(obj).find((m) => scSymbol(m.key) === 'amount');
        if (holder && amount) see(`${holder}|sac:${str(e.contract)}`, BigInt(scInt(amount.val) ?? '0'), kind);
      }
    }
  }
  const out = new Map<string, bigint>();
  for (const [k, v] of last) {
    const d = v - (first.get(k) ?? 0n);
    if (d !== 0n) out.set(k, d);
  }
  return out;
}

/** The same deltas from the analysis. */
function analysisDeltas(a: TransactionAnalysis): Map<string, bigint> {
  const out = new Map<string, bigint>();
  const add = (k: string, v: bigint) => out.set(k, (out.get(k) ?? 0n) + v);
  for (const e of a.effects) {
    if (e.account.startsWith('C')) {
      // Only Stellar Asset Contracts store balances in a known format.
      if (e.asset.decimals !== null) add(`${e.account}|sac:${e.asset.id}`, BigInt(e.amount));
    } else if (e.asset.code === 'XLM' && e.asset.issuer === null && e.asset.decimals === 7) {
      add(`${e.account}|XLM`, BigInt(e.amount));
    } else if (e.asset.issuer) {
      add(`${e.account}|${e.asset.code}:${e.asset.issuer}`, BigInt(e.amount));
    }
  }
  // Fees are excluded on both sides: the charge and the refund are both
  // applied outside the per-transaction meta this compares against.
  for (const [k, v] of out) if (v === 0n) out.delete(k);
  return out;
}

test('asset movements agree with the ledger balance changes (differential)', () => {
  const mismatches: string[] = [];
  let checked = 0;
  for (const tx of corpus) {
    if (tx.status !== 'SUCCESS' || !tx.resultMetaXdr) continue;
    const a = analyzeTransaction(tx);
    const ledger = ledgerDeltas(tx);
    const ours = analysisDeltas(a);
    // Compare every balance kind both sides can see. Custom-token storage is
    // not standardized, so only XLM, trustlines and SAC contract balances count.
    const keys = new Set([...ledger.keys(), ...ours.keys()]);
    for (const k of keys) {
      if (!(k.endsWith('|XLM') || k.includes('|sac:') || /\|[A-Za-z0-9]+:G/.test(k))) continue;
      if (k.includes('|sac:') && !k.startsWith('C')) continue;
      checked++;
      const l = ledger.get(k) ?? 0n;
      const o = ours.get(k) ?? 0n;
      if (l !== o) mismatches.push(`${tx.network} ${tx.hash} ${k}: ledger ${l}, analysis ${o}`);
    }
  }
  assert.ok(checked > 50, `only ${checked} balances compared`);
  assert.deepEqual(mismatches, [], mismatches.join('\n'));
});
