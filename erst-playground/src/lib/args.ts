// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import type { ArgType, TypedArg } from './api';

/** How an argument field is edited: a scalar type, or raw JSON for anything composite. */
export type FieldKind = Exclude<ArgType, 'vec' | 'map' | 'void'> | 'json';

const RUST_TO_KIND: Record<string, FieldKind> = {
  bool: 'bool',
  u32: 'u32',
  i32: 'i32',
  u64: 'u64',
  i64: 'i64',
  u128: 'u128',
  i128: 'i128',
  U256: 'u256',
  I256: 'i256',
  Symbol: 'symbol',
  String: 'string',
  Bytes: 'bytes',
  Address: 'address',
};

export function fieldKindFor(rustType: string): FieldKind {
  const t = rustType.replace(/^soroban_sdk::/, '').replace(/^&/, '').trim();
  if (RUST_TO_KIND[t]) return RUST_TO_KIND[t];
  if (/^BytesN\s*</.test(t)) return 'bytes';
  return 'json';
}

export const PLACEHOLDER: Record<FieldKind, string> = {
  bool: 'true or false',
  u32: '0',
  i32: '0',
  u64: '0',
  i64: '0',
  u128: '0',
  i128: '0',
  u256: '0',
  i256: '0',
  symbol: 'hello',
  string: 'any text',
  bytes: '0x00ff',
  address: 'G... or C...',
  json: '{"type": "vec", "value": ["u32:1"]}',
};

// No BigInt literals: the app's TypeScript target is ES2017.
const pow2 = (n: number) => BigInt(2) ** BigInt(n);
const ZERO = BigInt(0);
const ONE = BigInt(1);

const RANGES: Partial<Record<FieldKind, [bigint, bigint]>> = {
  u32: [ZERO, pow2(32) - ONE],
  i32: [-pow2(31), pow2(31) - ONE],
  u64: [ZERO, pow2(64) - ONE],
  i64: [-pow2(63), pow2(63) - ONE],
  u128: [ZERO, pow2(128) - ONE],
  i128: [-pow2(127), pow2(127) - ONE],
  u256: [ZERO, pow2(256) - ONE],
  i256: [-pow2(255), pow2(255) - ONE],
};

export type ArgCheck = { ok: true; arg: TypedArg } | { ok: false; message: string };

/** Validate one field's text and turn it into the API's typed argument. */
export function checkArg(kind: FieldKind, text: string): ArgCheck {
  const v = text.trim();
  if (kind === 'string') return { ok: true, arg: { type: 'string', value: text } };
  if (v === '') return { ok: false, message: 'Required' };
  switch (kind) {
    case 'bool':
      if (v !== 'true' && v !== 'false') return { ok: false, message: 'Enter true or false' };
      return { ok: true, arg: { type: 'bool', value: v === 'true' } };
    case 'symbol':
      if (!/^[A-Za-z0-9_]{1,32}$/.test(v)) return { ok: false, message: '1-32 characters: letters, digits, _' };
      return { ok: true, arg: { type: 'symbol', value: v } };
    case 'address':
      if (!/^[GC][A-Z2-7]{55}$/.test(v)) return { ok: false, message: 'A 56-character G... or C... address' };
      return { ok: true, arg: { type: 'address', value: v } };
    case 'bytes': {
      const hex = v.replace(/^0x/i, '');
      if (!/^(?:[0-9a-fA-F]{2})*$/.test(hex)) return { ok: false, message: 'Even-length hex, e.g. 0x00ff' };
      return { ok: true, arg: { type: 'bytes', value: hex } };
    }
    case 'json': {
      try {
        const parsed = JSON.parse(v);
        if (typeof parsed === 'string' && parsed.includes(':')) return { ok: true, arg: parsed as unknown as TypedArg };
        if (!parsed || typeof parsed !== 'object' || typeof parsed.type !== 'string') {
          return { ok: false, message: 'A typed value: {"type": "...", "value": ...}' };
        }
        return { ok: true, arg: parsed as TypedArg };
      } catch {
        return { ok: false, message: 'Not valid JSON' };
      }
    }
    default: {
      const range = RANGES[kind];
      if (!range) return { ok: false, message: 'Unsupported type' };
      if (!/^-?\d+$/.test(v)) return { ok: false, message: 'A whole number' };
      const n = BigInt(v);
      if (n < range[0] || n > range[1]) return { ok: false, message: `Out of range for ${kind}` };
      return { ok: true, arg: { type: kind, value: v } };
    }
  }
}

/** Shell-quote a value for the "Open in CLI" hint. */
export function shellQuote(s: string): string {
  return /^[A-Za-z0-9_.:\-/]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
