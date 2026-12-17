// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import { Address, StrKey, nativeToScVal, scValToBigInt, xdr } from '@stellar/stellar-base';
import type { ArgType, DecodedValue, TypedArg } from './types';

export const MAX_ARGS = 16;
const MAX_DEPTH = 4;
const MAX_NODES = 256;
const MAX_STRING = 4096;
const MAX_BYTES = 4096;

const INT_RANGES: Record<string, [bigint, bigint]> = {
  u32: [0n, 2n ** 32n - 1n],
  i32: [-(2n ** 31n), 2n ** 31n - 1n],
  u64: [0n, 2n ** 64n - 1n],
  i64: [-(2n ** 63n), 2n ** 63n - 1n],
  u128: [0n, 2n ** 128n - 1n],
  i128: [-(2n ** 127n), 2n ** 127n - 1n],
  u256: [0n, 2n ** 256n - 1n],
  i256: [-(2n ** 255n), 2n ** 255n - 1n],
};

const ARG_TYPES: ReadonlySet<string> = new Set<ArgType>([
  'bool', 'void', 'u32', 'i32', 'u64', 'i64', 'u128', 'i128', 'u256', 'i256',
  'symbol', 'string', 'bytes', 'address', 'vec', 'map',
]);

const SHORT_ALIASES: Record<string, ArgType> = { sym: 'symbol', str: 'string', addr: 'address' };

export class ArgError extends Error {}

/** Accepts "u32:7" style shorthand and turns it into a TypedArg. */
export function normalizeArg(input: unknown, path: string): TypedArg {
  if (typeof input === 'string') {
    const idx = input.indexOf(':');
    if (idx <= 0) throw new ArgError(`${path}: expected "type:value", e.g. "u32:7" or "symbol:hello"`);
    const rawType = input.slice(0, idx).trim().toLowerCase();
    const type = (SHORT_ALIASES[rawType] ?? rawType) as ArgType;
    const value = input.slice(idx + 1);
    if (type === 'vec' || type === 'map') throw new ArgError(`${path}: vec and map need the object form {"type", "value"}`);
    if (type === 'bool') {
      if (value !== 'true' && value !== 'false') throw new ArgError(`${path}: bool must be true or false`);
      return { type, value: value === 'true' };
    }
    return { type, value };
  }
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const obj = input as Record<string, unknown>;
    if (typeof obj.type !== 'string') throw new ArgError(`${path}: missing "type"`);
    const rawType = obj.type.toLowerCase();
    return { type: (SHORT_ALIASES[rawType] ?? rawType) as ArgType, value: obj.value };
  }
  throw new ArgError(`${path}: each argument is a {"type", "value"} object or a "type:value" string`);
}

function parseInteger(type: string, value: unknown, path: string): bigint {
  let n: bigint;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new ArgError(`${path}: ${type} must be an integer (pass large values as a string)`);
    n = BigInt(value);
  } else if (typeof value === 'string' && /^-?\d{1,80}$/.test(value.trim())) {
    n = BigInt(value.trim());
  } else {
    throw new ArgError(`${path}: ${type} must be a whole number`);
  }
  const [min, max] = INT_RANGES[type];
  if (n < min || n > max) throw new ArgError(`${path}: ${n} is out of range for ${type}`);
  return n;
}

/** Validate a typed argument and build its ScVal. Throws ArgError with a path-qualified message. */
export function toScVal(arg: TypedArg, path = 'args[0]', depth = 0, budget = { nodes: 0 }): xdr.ScVal {
  if (depth > MAX_DEPTH) throw new ArgError(`${path}: nested deeper than ${MAX_DEPTH} levels`);
  if (++budget.nodes > MAX_NODES) throw new ArgError(`arguments contain more than ${MAX_NODES} values`);
  if (!ARG_TYPES.has(arg.type)) {
    throw new ArgError(`${path}: unknown type "${arg.type}". Use one of ${[...ARG_TYPES].join(', ')}`);
  }
  const { type, value } = arg;
  switch (type) {
    case 'bool':
      if (typeof value !== 'boolean') throw new ArgError(`${path}: bool must be true or false`);
      return xdr.ScVal.scvBool(value);
    case 'void':
      return xdr.ScVal.scvVoid();
    case 'u32':
    case 'i32':
    case 'u64':
    case 'i64':
    case 'u128':
    case 'i128':
    case 'u256':
    case 'i256': {
      const n = parseInteger(type, value, path);
      if (type === 'u32') return xdr.ScVal.scvU32(Number(n));
      if (type === 'i32') return xdr.ScVal.scvI32(Number(n));
      return nativeToScVal(n, { type });
    }
    case 'symbol':
      if (typeof value !== 'string' || !/^[A-Za-z0-9_]{1,32}$/.test(value)) {
        throw new ArgError(`${path}: a symbol is 1-32 characters of a-z, A-Z, 0-9 and _`);
      }
      return nativeToScVal(value, { type: 'symbol' });
    case 'string':
      if (typeof value !== 'string') throw new ArgError(`${path}: string must be text`);
      if (Buffer.byteLength(value) > MAX_STRING) throw new ArgError(`${path}: string longer than ${MAX_STRING} bytes`);
      return xdr.ScVal.scvString(value);
    case 'bytes': {
      if (typeof value !== 'string') throw new ArgError(`${path}: bytes must be a hex string`);
      const hex = value.trim().replace(/^0x/i, '');
      if (!/^(?:[0-9a-fA-F]{2})*$/.test(hex)) throw new ArgError(`${path}: bytes must be an even-length hex string`);
      if (hex.length / 2 > MAX_BYTES) throw new ArgError(`${path}: more than ${MAX_BYTES} bytes`);
      return xdr.ScVal.scvBytes(Buffer.from(hex, 'hex'));
    }
    case 'address': {
      if (typeof value !== 'string') throw new ArgError(`${path}: address must be a G... or C... strkey`);
      const v = value.trim();
      if (!StrKey.isValidEd25519PublicKey(v) && !StrKey.isValidContract(v)) {
        throw new ArgError(`${path}: "${v.slice(0, 60)}" is not a valid G... account or C... contract address`);
      }
      return new Address(v).toScVal();
    }
    case 'vec': {
      if (!Array.isArray(value)) throw new ArgError(`${path}: vec value must be an array`);
      return xdr.ScVal.scvVec(
        value.map((item, i) => toScVal(normalizeArg(item, `${path}[${i}]`), `${path}[${i}]`, depth + 1, budget)),
      );
    }
    case 'map': {
      if (!Array.isArray(value)) throw new ArgError(`${path}: map value must be an array of [key, value] pairs`);
      const entries = value.map((pair, i) => {
        if (!Array.isArray(pair) || pair.length !== 2) throw new ArgError(`${path}[${i}]: expected a [key, value] pair`);
        return new xdr.ScMapEntry({
          key: toScVal(normalizeArg(pair[0], `${path}[${i}].key`), `${path}[${i}].key`, depth + 1, budget),
          val: toScVal(normalizeArg(pair[1], `${path}[${i}].value`), `${path}[${i}].value`, depth + 1, budget),
        });
      });
      return xdr.ScVal.scvMap(entries);
    }
  }
  throw new ArgError(`${path}: unsupported type`);
}

/** Validate the whole args array. */
export function parseArgs(args: unknown): xdr.ScVal[] {
  if (args === undefined || args === null) return [];
  if (!Array.isArray(args)) throw new ArgError('args must be an array');
  if (args.length > MAX_ARGS) throw new ArgError(`at most ${MAX_ARGS} arguments`);
  const budget = { nodes: 0 };
  return args.map((a, i) => toScVal(normalizeArg(a, `args[${i}]`), `args[${i}]`, 0, budget));
}

const MAX_DISPLAY = 2000;

function clip(s: string): string {
  return s.length > MAX_DISPLAY ? s.slice(0, MAX_DISPLAY) + '…' : s;
}

function addressString(addr: xdr.ScAddress): string {
  try {
    return Address.fromScAddress(addr).toString();
  } catch {
    return `address(${addr.switch().name})`;
  }
}

/** Render an ScVal the way a Rust developer would read it. */
export function displayScVal(v: xdr.ScVal, depth = 0): string {
  if (depth > 8) return '…';
  const name = v.switch().name;
  switch (name) {
    case 'scvBool':
      return String(v.b());
    case 'scvVoid':
      return '()';
    case 'scvU32':
      return String(v.u32());
    case 'scvI32':
      return String(v.i32());
    case 'scvU64':
    case 'scvI64':
    case 'scvU128':
    case 'scvI128':
    case 'scvU256':
    case 'scvI256':
    case 'scvTimepoint':
    case 'scvDuration':
      try {
        return scValToBigInt(v).toString();
      } catch {
        return name;
      }
    case 'scvSymbol':
      return v.sym().toString();
    case 'scvString':
      return JSON.stringify(v.str().toString());
    case 'scvBytes':
      return '0x' + Buffer.from(v.bytes()).toString('hex');
    case 'scvAddress':
      return addressString(v.address());
    case 'scvVec':
      return '[' + (v.vec() ?? []).map((x) => displayScVal(x, depth + 1)).join(', ') + ']';
    case 'scvMap':
      return (
        '{' +
        (v.map() ?? []).map((e) => `${displayScVal(e.key(), depth + 1)}: ${displayScVal(e.val(), depth + 1)}`).join(', ') +
        '}'
      );
    case 'scvError': {
      const err = v.error();
      const t = err.switch().name.replace(/^sce/, '');
      const code = t === 'Contract' ? `#${err.contractCode()}` : err.code().name.replace(/^scec/, '');
      return `Error(${t}, ${code})`;
    }
    case 'scvLedgerKeyContractInstance':
      return 'ContractInstance';
    default:
      return name.replace(/^scv/, '');
  }
}

function typeName(v: xdr.ScVal): string {
  const name = v.switch().name.replace(/^scv/, '');
  const map: Record<string, string> = { Bool: 'bool', Void: 'void', U32: 'u32', I32: 'i32', U64: 'u64', I64: 'i64', U128: 'u128', I128: 'i128', U256: 'u256', I256: 'i256' };
  return map[name] ?? name.toLowerCase();
}

export function decodeScVal(v: xdr.ScVal): DecodedValue {
  return { type: typeName(v), display: clip(displayScVal(v)) };
}

/** Decode base64 ScVal XDR as erst-sim emits it in events. */
export function decodeScValBase64(b64: string): DecodedValue {
  try {
    return decodeScVal(xdr.ScVal.fromXDR(b64, 'base64'));
  } catch {
    return { type: 'xdr', display: clip(b64) };
  }
}
