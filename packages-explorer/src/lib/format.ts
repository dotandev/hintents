// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import type { Json, SpecType } from './soroban';

type Obj = { readonly [key: string]: Json };
const obj = (v: Json | undefined): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});

const PRIMITIVE_NAMES: Record<string, string> = {
  val: 'Val',
  bool: 'bool',
  void: '()',
  error: 'Error',
  u32: 'u32',
  i32: 'i32',
  u64: 'u64',
  i64: 'i64',
  timepoint: 'Timepoint',
  duration: 'Duration',
  u128: 'u128',
  i128: 'i128',
  u256: 'U256',
  i256: 'I256',
  bytes: 'Bytes',
  string: 'String',
  symbol: 'Symbol',
  address: 'Address',
  muxed_address: 'MuxedAddress',
};

/** A type rendered as Rust-like tokens, so the UI can colour each part. */
export type TypeToken = { text: string; role: 'prim' | 'udt' | 'punct' };

export function typeTokens(t: SpecType): TypeToken[] {
  if (typeof t === 'string') return [{ text: PRIMITIVE_NAMES[t] ?? t, role: 'prim' }];
  const [kind, raw] = Object.entries(obj(t))[0] ?? ['?', null];
  const body = obj(raw);
  const generic = (name: string, args: SpecType[]): TypeToken[] => {
    const out: TypeToken[] = [{ text: name, role: 'prim' }, { text: '<', role: 'punct' }];
    args.forEach((a, i) => {
      if (i) out.push({ text: ', ', role: 'punct' });
      out.push(...typeTokens(a));
    });
    out.push({ text: '>', role: 'punct' });
    return out;
  };
  switch (kind) {
    case 'option':
      return generic('Option', [body.value_type]);
    case 'result':
      return generic('Result', [body.ok_type, body.error_type]);
    case 'vec':
      return generic('Vec', [body.element_type]);
    case 'map':
      return generic('Map', [body.key_type, body.value_type]);
    case 'tuple': {
      const items = Array.isArray(body.value_types) ? (body.value_types as SpecType[]) : [];
      const out: TypeToken[] = [{ text: '(', role: 'punct' }];
      items.forEach((a, i) => {
        if (i) out.push({ text: ', ', role: 'punct' });
        out.push(...typeTokens(a));
      });
      out.push({ text: ')', role: 'punct' });
      return out;
    }
    case 'bytes_n':
      return [{ text: `BytesN<${String(body.n)}>`, role: 'prim' }];
    case 'udt':
      return [{ text: String(body.name), role: 'udt' }];
    default:
      return [{ text: kind, role: 'prim' }];
  }
}

export function typeToString(t: SpecType): string {
  return typeTokens(t)
    .map((x) => x.text)
    .join('');
}

/**
 * Compact, readable rendering of an ScVal in SEP-51 JSON form:
 * { symbol: "x" } -> x, { u32: 7 } -> 7, { map: [...] } -> { k: v }.
 */
export function formatScVal(v: Json, depth = 0): string {
  if (depth > 6) return '…';
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map((x) => formatScVal(x, depth + 1)).join(', ')}]`;
  const entries = Object.entries(v as Obj);
  if (entries.length !== 1) return JSON.stringify(v);
  const [kind, inner] = entries[0];
  switch (kind) {
    case 'symbol':
    case 'address':
      return String(inner);
    case 'string':
      return JSON.stringify(inner);
    case 'bytes':
      return `0x${String(inner)}`;
    case 'bool':
    case 'u32':
    case 'i32':
    case 'u64':
    case 'i64':
    case 'u128':
    case 'i128':
    case 'u256':
    case 'i256':
    case 'timepoint':
    case 'duration':
      return String(inner);
    case 'vec':
      return Array.isArray(inner) ? `[${inner.map((x) => formatScVal(x, depth + 1)).join(', ')}]` : '[]';
    case 'map':
      return Array.isArray(inner)
        ? `{ ${inner
            .map((e) => `${formatScVal(obj(e).key, depth + 1)}: ${formatScVal(obj(e).val, depth + 1)}`)
            .join(', ')} }`
        : '{}';
    default:
      return JSON.stringify(v);
  }
}

/** Asset label for a Stellar Asset Contract, read from its METADATA storage entry. */
export function sacAssetLabel(storage: { key: Json; val: Json }[]): string | null {
  for (const item of storage) {
    if (formatScVal(item.key) !== 'METADATA') continue;
    const fields = obj(item.val).map;
    if (!Array.isArray(fields)) continue;
    for (const f of fields) {
      if (obj(obj(f).key).symbol !== 'name') continue;
      const name = String(obj(obj(f).val).string ?? '');
      if (name === 'native') return 'XLM (native)';
      const [code, issuer] = name.split(':');
      return issuer ? `${code} · issuer ${shorten(issuer, 4)}` : name || null;
    }
  }
  return null;
}

export function shorten(s: string, keep = 6) {
  return s.length <= keep * 2 + 1 ? s : `${s.slice(0, keep)}…${s.slice(-keep)}`;
}

/**
 * Parses "Error(Contract, #3)", "#3", "3" or "HostError: Error(Contract, #3)"
 * into the contract error code.
 */
export function parseContractErrorCode(input: string): number | null {
  const s = input.trim();
  if (!s) return null;
  const m = s.match(/Error\(\s*Contract\s*,\s*#?(\d+)\s*\)/i) ?? s.match(/^#?(\d+)$/);
  return m ? Number(m[1]) : null;
}
