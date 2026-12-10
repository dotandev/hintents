// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// Usage: tsx scripts/explain.ts <network> <tx-hash>
import { ErstClient } from '../src/index.js';

const [network = 'mainnet', hash] = process.argv.slice(2);
if (!hash) {
  console.error('usage: tsx scripts/explain.ts <network> <tx-hash>');
  process.exit(2);
}
const client = new ErstClient({ network });
const res = await client.explainTransaction(hash);
console.log(JSON.stringify(res, null, 2));
