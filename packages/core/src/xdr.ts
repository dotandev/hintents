// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// XDR decoding. stellar-sdk decodes XDR into its JSON form (snake_case keys,
// unions as single-key objects, 64- and 128-bit integers as strings); the rest
// of @erstt/core works on that JSON so it never depends on accessor APIs.

import { xdr } from '@stellar/stellar-sdk';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

type XdrTypeName = 'TransactionEnvelope' | 'TransactionResult' | 'TransactionMeta' | 'DiagnosticEvent' | 'ContractEvent' | 'TransactionEvent' | 'SorobanTransactionData' | 'SorobanAuthorizationEntry' | 'ScVal';

export function decode(type: XdrTypeName, base64: string): Json {
  const T = (xdr as unknown as Record<string, { fromXdr(b: string, f: 'base64'): { toJson(): unknown } }>)[type];
  if (!T) throw new Error(`unknown XDR type ${type}`);
  return T.fromXdr(base64, 'base64').toJson() as Json;
}

export function tryDecode(type: XdrTypeName, base64: string | null | undefined): Json | null {
  if (!base64) return null;
  try {
    return decode(type, base64);
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------- helpers */

export const obj = (v: Json | undefined): JsonObject => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
export const arr = (v: Json | undefined): Json[] => (Array.isArray(v) ? v : []);
export const str = (v: Json | undefined): string | null => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : null);

/** The arm of a union: `{ arm: body }` gives `['arm', body]`; a bare string is an arm with no body. */
export function arm(v: Json | undefined): [string, Json] {
  if (typeof v === 'string') return [v, null];
  const o = obj(v);
  const k = Object.keys(o)[0];
  return k === undefined ? ['', null] : [k, o[k] ?? null];
}

/* ------------------------------------------------------------ ScVal */

/** A short, readable rendering of an ScVal, for previews and summaries. */
export function scValDisplay(v: Json | undefined, depth = 0): string {
  if (v === 'void' || v === null || v === undefined) return '()';
  const [k, b] = arm(v);
  switch (k) {
    case 'bool':
      return String(b);
    case 'u32': case 'i32': case 'u64': case 'i64': case 'u128': case 'i128': case 'u256': case 'i256':
    case 'timepoint': case 'duration':
      return String(b);
    case 'symbol':
      return String(b);
    case 'string':
      return JSON.stringify(b);
    case 'bytes':
      return `0x${String(b)}`;
    case 'address':
      return String(b);
    case 'error': {
      const [t, c] = arm(b);
      return `Error(${t}, ${typeof c === 'number' ? `#${c}` : String(c)})`;
    }
    case 'vec': {
      if (depth > 3) return '[…]';
      const items = arr(b);
      const shown = items.slice(0, 8).map((x) => scValDisplay(x, depth + 1));
      return `[${shown.join(', ')}${items.length > 8 ? `, …${items.length - 8} more` : ''}]`;
    }
    case 'map': {
      if (depth > 3) return '{…}';
      const entries = arr(b).map((e) => `${scValDisplay(obj(e).key, depth + 1)}: ${scValDisplay(obj(e).val, depth + 1)}`);
      return `{${entries.slice(0, 8).join(', ')}${entries.length > 8 ? ', …' : ''}}`;
    }
    case 'ledger_key_contract_instance':
      return 'instance';
    default:
      return k || '?';
  }
}

export const scSymbol = (v: Json | undefined): string | null => {
  const [k, b] = arm(v);
  return k === 'symbol' ? String(b) : null;
};
export const scAddress = (v: Json | undefined): string | null => {
  const [k, b] = arm(v);
  return k === 'address' ? String(b) : null;
};
export const scString = (v: Json | undefined): string | null => {
  const [k, b] = arm(v);
  return k === 'string' ? String(b) : null;
};
/** An integer ScVal as a decimal string. */
export const scInt = (v: Json | undefined): string | null => {
  const [k, b] = arm(v);
  return /^[ui](32|64|128|256)$/.test(k) ? String(b) : null;
};

/* ---------------------------------------------------------- amounts */

/** Formats an integer amount with `decimals` places, trimming trailing zeros. */
export function formatAmount(amount: string, decimals: number): string {
  const neg = amount.startsWith('-');
  let digits = neg ? amount.slice(1) : amount;
  let z = 0;
  while (z < digits.length - 1 && digits[z] === '0') z++;
  digits = digits.slice(z);
  const padded = digits.padStart(decimals + 1, '0');
  const whole = padded.slice(0, padded.length - decimals);
  const frac = decimals > 0 ? padded.slice(-decimals).replace(/0+$/, '') : '';
  // Group thousands with a loop: a lookahead regex here backtracks on long inputs.
  let grouped = '';
  for (let i = 0; i < whole.length; i++) {
    if (i > 0 && (whole.length - i) % 3 === 0) grouped += ',';
    grouped += whole[i];
  }
  return `${neg ? '-' : ''}${grouped}${frac ? `.${frac}` : ''}`;
}

export const shortAddress = (a: string): string => (a.length > 12 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a);
