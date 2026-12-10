// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import { Asset, Networks } from '@stellar/stellar-sdk';
import type { AssetRef } from './analysis.js';
import { arm, formatAmount, obj, shortAddress, str, type Json } from './xdr.js';

/** Classic amounts are int64 stroops: seven decimal places. */
export const CLASSIC_DECIMALS = 7;

/** The native asset's contract on the public networks, so XLM is named without a lookup. */
export const NATIVE_SAC: Record<string, string> = Object.fromEntries(
  [Networks.PUBLIC, Networks.TESTNET, Networks.FUTURENET].map((p) => [Asset.native().contractId(p), 'XLM']),
);

/** Metadata the caller knows about token contracts (symbol, decimals). */
export interface TokenInfo {
  code: string;
  issuer?: string | null;
  decimals: number;
}
export type TokenDirectory = Record<string, TokenInfo>;

export function classicAsset(v: Json | undefined): AssetRef {
  const [k, b] = arm(v);
  if (k === 'native' || k === '') return { id: 'native', code: 'XLM', issuer: null, decimals: CLASSIC_DECIMALS };
  const body = obj(b);
  const code = (str(body.asset_code) ?? '').replace(/\0+$/, '');
  const issuer = str(body.issuer);
  return { id: `classic:${code}:${issuer ?? ''}`, code, issuer, decimals: CLASSIC_DECIMALS };
}

export const classicAmount = (v: Json | undefined): string => formatAmount(str(v) ?? '0', CLASSIC_DECIMALS);

/**
 * The asset a token contract represents. Stellar Asset Contract events name
 * their asset ("native" or "CODE:ISSUER") in the last topic; other tokens
 * need a directory entry, or fall back to the shortened contract ID.
 */
export function tokenAsset(contractId: string, sacName: string | null, directory: TokenDirectory): AssetRef {
  const known = directory[contractId];
  if (known) return { id: contractId, code: known.code, issuer: known.issuer ?? null, decimals: known.decimals };
  if (sacName === 'native') return { id: contractId, code: 'XLM', issuer: null, decimals: CLASSIC_DECIMALS };
  if (sacName && sacName.includes(':')) {
    const [code, issuer] = sacName.split(':');
    return { id: contractId, code: code ?? sacName, issuer: issuer ?? null, decimals: CLASSIC_DECIMALS };
  }
  return { id: contractId, code: shortAddress(contractId), issuer: null, decimals: null };
}
