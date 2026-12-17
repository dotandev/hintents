// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// Loads the evaluation corpus: real mainnet and testnet transactions stored
// as gzipped JSON lines (one RPC getTransactions record per line).

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import type { ConfirmedTransaction } from '../src/index.js';

export interface CorpusEntry extends ConfirmedTransaction {
  hash: string;
  ledger: number;
  status: 'SUCCESS' | 'FAILED';
}

export const corpusDir = join(dirname(fileURLToPath(import.meta.url)), 'corpus');

export function loadCorpus(): CorpusEntry[] {
  const entries: CorpusEntry[] = [];
  for (const file of readdirSync(corpusDir).sort()) {
    if (!/\.jsonl(\.gz)?$/.test(file)) continue;
    const raw = readFileSync(join(corpusDir, file));
    const text = file.endsWith('.gz') ? gunzipSync(raw).toString('utf8') : raw.toString('utf8');
    for (const line of text.split('\n')) if (line.trim()) entries.push(JSON.parse(line) as CorpusEntry);
  }
  return entries;
}
