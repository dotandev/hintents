// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// Evaluates @erstt/core against the corpus and prints the numbers the spec
// tracks per release. With --update, also rewrites expected.json, the golden
// causes that corpus.test.ts checks.
//
// Usage: tsx test/evaluate.ts [--update]

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { analyzeTransaction, type TransactionAnalysis } from '../src/index.js';
import { corpusDir, loadCorpus } from './corpus.js';

const GENERIC = new Set(['unknown', 'host_error']);

export interface Expected {
  cause: string | null;
  contractErrorCode?: number;
  operationIndex?: number | null;
}

export function expectedFor(a: TransactionAnalysis): Expected {
  if (a.outcome.kind !== 'failure') return { cause: null };
  const c = a.outcome.cause;
  const e: Expected = { cause: c.code, operationIndex: c.operationIndex };
  if (c.contractError) e.contractErrorCode = c.contractError.code;
  return e;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const corpus = loadCorpus();
  const byCause = new Map<string, number>();
  const generic: string[] = [];
  const expected: Record<string, Expected> = {};
  let failures = 0;
  let successes = 0;
  let effectsFound = 0;
  let unrecognized = 0;
  let statusMismatch = 0;
  const started = performance.now();

  for (const tx of corpus) {
    const a = analyzeTransaction(tx);
    expected[`${tx.network}:${tx.hash}`] = expectedFor(a);
    if ((a.outcome.kind === 'failure') !== (tx.status === 'FAILED')) statusMismatch++;
    if (a.outcome.kind !== 'failure') {
      successes++;
      if (a.effects.length) effectsFound++;
      unrecognized += a.unrecognizedEvents;
      continue;
    }
    failures++;
    const code = a.outcome.cause.code;
    byCause.set(code, (byCause.get(code) ?? 0) + 1);
    if (GENERIC.has(code)) generic.push(`${tx.network} ${tx.hash} ${a.outcome.cause.resultCodes.join(' / ')}`);
  }
  const ms = performance.now() - started;

  const specific = failures - generic.length;
  console.log(`corpus: ${corpus.length} transactions (${failures} failed, ${successes} succeeded)`);
  console.log(`status agreement: ${corpus.length - statusMismatch}/${corpus.length}`);
  console.log(`failures with a specific cause: ${specific}/${failures} (${((100 * specific) / Math.max(failures, 1)).toFixed(1)}%)`);
  console.log(`successes with asset movements decoded: ${effectsFound}/${successes}; unrecognized contract events: ${unrecognized}`);
  console.log(`analysis time: ${(ms / corpus.length).toFixed(2)} ms per transaction`);
  console.log('causes:');
  for (const [code, n] of [...byCause].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(4)}  ${code}`);
  if (generic.length) {
    console.log('generic (needs a rule or a replay):');
    for (const g of generic) console.log(`  ${g}`);
  }
  if (process.argv.includes('--update')) {
    writeFileSync(join(corpusDir, 'expected.json'), JSON.stringify(expected, null, 1) + '\n');
    console.log('wrote expected.json');
  }
}
