// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// Collects real transactions into the evaluation corpus used by @erstt/core's
// tests. Failures are sampled across result signatures so rare causes are
// represented, not just the most common bot failures.
//
// Usage: [SOROBAN_ONLY=1] tsx scripts/collect-corpus.ts <network> <maxFailures> <maxSuccesses> [pages]
// Writes ../core/test/corpus/<network>.jsonl.gz (merged with what is already there).

import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { xdr } from '@stellar/stellar-sdk';
import { ErstClient } from '../src/index.js';

const [network = 'mainnet', maxFailures = '120', maxSuccesses = '40', pagesArg = '60'] = process.argv.slice(2);
const client = new ErstClient({ network });
// SOROBAN_ONLY=1 keeps only failed contract calls, which are rarer than classic failures.
const sorobanOnly = process.env.SOROBAN_ONLY === '1';
const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', '..', 'core', 'test', 'corpus', `${network}.jsonl.gz`);

interface RawTx {
  status: string;
  txHash: string;
  ledger: number;
  envelopeXdr: string;
  resultXdr: string;
  resultMetaXdr: string;
  events?: { diagnosticEventsXdr?: string[] };
  diagnosticEventsXdr?: string[];
}

const PER_SIGNATURE = 6;

/** A failure's signature: result codes down to the operation, plus the host error type. */
function signature(tx: RawTx): string {
  const r = JSON.stringify(xdr.TransactionResult.fromXdr(tx.resultXdr, 'base64').toJson());
  const codes = [...r.matchAll(/"(tx_[a-z_]+|op_[a-z_]+)"|"([a-z_]+)":"([a-z_]+)"/g)].map((m) => m[1] ?? `${m[2]}.${m[3]}`);
  let host = '';
  if (r.includes('"trapped"')) {
    const meta = JSON.stringify(xdr.TransactionMeta.fromXdr(tx.resultMetaXdr, 'base64').toJson());
    // The first host error event: {"symbol":"error"},{"error":{"<type>":...}} emitted by a contract.
    const m = /"contract_id":"(C[A-Z2-7]{55})","type":"diagnostic","body":\{"v0":\{"topics":\[\{"symbol":"error"\},\{"error":\{"([a-z_]+)"/.exec(meta);
    host = m ? `:${m[2]}:${m[1]}` : ':none';
  }
  return codes.slice(0, 4).join('/') + host;
}

const isSoroban = (tx: RawTx) => JSON.stringify(xdr.TransactionEnvelope.fromXdr(tx.envelopeXdr, 'base64').toJson()).includes('invoke_host_function');
const movesTokens = (tx: RawTx) => /"transfer"|"mint"|"burn"|"approve"/.test(JSON.stringify(xdr.TransactionMeta.fromXdr(tx.resultMetaXdr, 'base64').toJson()));

const latest = (await client.rpc<{ sequence: number }>('getLatestLedger')).sequence;
const bySignature = new Map<string, number>();
const failures: RawTx[] = [];
const successes: RawTx[] = [];
let cursor: string | undefined;
// Start well behind the tip so pages are complete, and walk forward.
const startLedger = latest - Number(pagesArg) * 40;

for (let page = 0; page < Number(pagesArg); page++) {
  const params = cursor ? { pagination: { cursor, limit: 200 } } : { startLedger, pagination: { limit: 200 } };
  const res = await client.rpc<{ transactions: RawTx[]; cursor: string }>('getTransactions', params);
  cursor = res.cursor;
  for (const tx of res.transactions) {
    if (tx.status === 'FAILED' && failures.length < Number(maxFailures) && (!sorobanOnly || isSoroban(tx))) {
      const sig = signature(tx);
      const n = bySignature.get(sig) ?? 0;
      if (n < PER_SIGNATURE) {
        bySignature.set(sig, n + 1);
        failures.push(tx);
      }
    } else if (tx.status === 'SUCCESS' && successes.length < Number(maxSuccesses) && isSoroban(tx) && movesTokens(tx)) {
      successes.push(tx);
    }
  }
  if (failures.length >= Number(maxFailures) && successes.length >= Number(maxSuccesses)) break;
  if (!res.transactions.length) break;
}

const keep = (tx: RawTx) =>
  JSON.stringify({
    network,
    hash: tx.txHash,
    ledger: tx.ledger,
    status: tx.status,
    envelopeXdr: tx.envelopeXdr,
    resultXdr: tx.resultXdr,
    resultMetaXdr: tx.resultMetaXdr,
    diagnosticEventsXdr: tx.diagnosticEventsXdr ?? tx.events?.diagnosticEventsXdr ?? null,
  });

mkdirSync(dirname(out), { recursive: true });
let previous: string[] = [];
try {
  previous = gunzipSync(readFileSync(out)).toString('utf8').trim().split('\n').filter(Boolean);
} catch (e) {
  if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
}
const seen = new Set(previous.map((l) => (JSON.parse(l) as { hash: string }).hash));
const lines = [...previous, ...[...failures, ...successes].filter((t) => !seen.has(t.txHash)).map(keep)];
writeFileSync(out, gzipSync(lines.join('\n') + '\n', { level: 9 }));
console.log(`${network}: ${failures.length} failures across ${bySignature.size} signatures, ${successes.length} token-moving successes; corpus now ${lines.length} transactions -> ${out}`);
for (const [sig, n] of [...bySignature].sort((a, b) => b[1] - a[1])) console.log(`  ${n}  ${sig}`);
