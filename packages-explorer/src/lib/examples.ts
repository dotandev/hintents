// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import type { NetworkId } from './networks';

export interface ExampleContract {
  id: string;
  network: NetworkId;
  label: string;
}

// Each ID was looked up against public RPC before it was listed here
// (December 2026). Asset contract IDs are derived from the asset and the
// network passphrase, so they are stable; testnet WASM contracts disappear
// when testnet is reset, so the mainnet router is the durable WASM example.
export const EXAMPLES: ExampleContract[] = [
  { id: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC', network: 'testnet', label: 'XLM asset contract' },
  { id: 'CAVZBJSSENTMZJW3K2PR66FTBPJTZBPRGO3PDFOVJYMHITFHTPKFCKYP', network: 'testnet', label: 'Lending market' },
  { id: 'CAG5LRYQ5JVEUI5TEID72EYOVX44TTUJT5BQR2J6J77FH65PCCFAJDDH', network: 'mainnet', label: 'Swap router' },
  { id: 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA', network: 'mainnet', label: 'XLM asset contract' },
];

export interface ExampleTx {
  hash: string;
  network: NetworkId;
  label: string;
}

// Real failed testnet transactions, checked with getTransaction (ledgers
// 6,149,885 and 6,161,431, December 2026). RPC keeps about 7 days of history,
// so these age out; replace them with fresh ones when they do.
export const EXAMPLE_TXS: ExampleTx[] = [
  { hash: '3f8abebbbc36abb35ea787d5ad2fc4124532318e20bfb2fead3d14e3793abbd9', network: 'testnet', label: 'Contract error #2' },
  { hash: 'b88ee7a89329d19841433e1569b613f12216ddfe54a0f00d7215d08f2a222e0c', network: 'testnet', label: 'Access outside the footprint' },
];
