// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// Reads a Soroban contract straight from public Soroban RPC, in the browser:
//   1. getLedgerEntries(contract instance)  -> executable, storage, TTL
//   2. getLedgerEntries(contract code)      -> WASM bytes (WASM contracts only)
//   3. WASM custom sections                 -> contractspecv0 / contractmetav0 / contractenvmetav0
// XDR is decoded with @stellar/stellar-sdk and handled as SEP-51 JSON, which
// keeps the rendering code independent of the SDK's class hierarchy.

import { NETWORKS, getRpcUrls, type NetworkId } from './networks';

/* ------------------------------------------------------------------ types */

export type Json = string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json };

/** A contract-spec type as SEP-51 JSON: "u32", { vec: { element_type } }, { udt: { name } } ... */
export type SpecType = Json;

export interface FnInput {
  name: string;
  doc: string;
  type: SpecType;
}

export interface FnSpec {
  name: string;
  doc: string;
  inputs: FnInput[];
  outputs: SpecType[];
}

export interface StructSpec {
  kind: 'struct';
  name: string;
  doc: string;
  fields: FnInput[];
}

export interface UnionSpec {
  kind: 'union';
  name: string;
  doc: string;
  cases: { name: string; doc: string; types: SpecType[] }[];
}

export interface EnumSpec {
  kind: 'enum' | 'error';
  name: string;
  doc: string;
  cases: { name: string; doc: string; value: number }[];
}

export type TypeSpec = StructSpec | UnionSpec | EnumSpec;

export interface EventSpec {
  name: string;
  doc: string;
  prefixTopics: string[];
  params: { name: string; doc: string; type: SpecType; location: string }[];
  dataFormat: string;
}

export interface ContractSpec {
  functions: FnSpec[];
  types: TypeSpec[];
  errors: EnumSpec[];
  events: EventSpec[];
}

export interface EntryLife {
  lastModifiedLedger: number | null;
  liveUntilLedger: number | null;
  /** True when liveUntilLedger has already passed: the entry is archived. */
  archived: boolean;
}

export interface StorageItem {
  key: Json;
  val: Json;
}

export type Executable =
  | { kind: 'stellar-asset' }
  | {
      kind: 'wasm';
      hash: string;
      /** null when the code entry was not returned (archived and evicted). */
      code: (EntryLife & { size: number; bytes: Uint8Array }) | null;
      spec: ContractSpec | null;
      meta: { key: string; val: string }[];
      protocol: { protocol: number; preRelease: number } | null;
      parseError: string | null;
    };

export interface ContractInfo {
  network: NetworkId;
  contractId: string;
  rpcUrl: string;
  latestLedger: number;
  /** Protocol the network runs now, from getLatestLedger. */
  networkProtocol: number | null;
  fetchedAt: number;
  instance: EntryLife & { storage: StorageItem[] };
  executable: Executable;
}

export type LookupErrorKind = 'invalid-id' | 'not-found' | 'rpc' | 'wrong-network';

export class LookupError extends Error {
  constructor(
    public kind: LookupErrorKind,
    message: string,
    public detail?: string,
  ) {
    super(message);
    this.name = 'LookupError';
  }
}

/* ------------------------------------------------------------- validation */

const CONTRACT_SHAPE = /^C[A-Z2-7]{55}$/;

/**
 * Cheap, synchronous shape check used while typing. The checksum is verified
 * by the SDK in lookupContract().
 */
export function describeIdProblem(raw: string): string | null {
  const id = raw.trim();
  if (!id) return 'Enter a contract ID.';
  if (CONTRACT_SHAPE.test(id)) return null;
  const upper = id.toUpperCase();
  if (CONTRACT_SHAPE.test(upper)) return null;
  if (/^G[A-Z2-7]{55}$/i.test(id)) return 'That is an account address (G…). Contract IDs start with C.';
  if (/^M[A-Z2-7]{68}$/i.test(id)) return 'That is a muxed account address (M…). Contract IDs start with C.';
  if (/^[0-9a-f]{64}$/i.test(id)) {
    return 'That looks like a 64-character hash. Paste it in the search box to decode it as a transaction, or compare it as a WASM hash.';
  }
  if (/^C/i.test(id)) return `Contract IDs are 56 characters; this one has ${id.length}.`;
  return 'Enter a contract ID (56 characters, starts with C) or a transaction hash (64 hex characters).';
}

export function normalizeId(raw: string) {
  return raw.trim().toUpperCase();
}

/* -------------------------------------------------------------------- rpc */

const RPC_TIMEOUT_MS = 15000;

export async function rpcCall<T>(url: string, method: string, params?: unknown): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RPC_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: controller.signal,
    });
  } catch (e) {
    const aborted = e instanceof DOMException && e.name === 'AbortError';
    throw new LookupError(
      'rpc',
      aborted ? `The RPC endpoint did not answer within ${RPC_TIMEOUT_MS / 1000} seconds.` : 'Could not reach the RPC endpoint.',
      `${method} → ${url}`,
    );
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    const hint = res.status === 429 ? ' The endpoint is rate limiting requests.' : '';
    throw new LookupError('rpc', `The RPC endpoint answered HTTP ${res.status}.${hint}`, `${method} → ${url}`);
  }

  let body: { result?: T; error?: { code: number; message: string } };
  try {
    body = await res.json();
  } catch {
    throw new LookupError('rpc', 'The RPC endpoint returned something that is not JSON.', `${method} → ${url}`);
  }
  if (body.error) {
    throw new LookupError('rpc', `RPC error ${body.error.code}: ${body.error.message}`, `${method} → ${url}`);
  }
  if (body.result === undefined) {
    throw new LookupError('rpc', 'The RPC endpoint returned an empty result.', `${method} → ${url}`);
  }
  return body.result;
}

// Remembers which endpoint answered last, so later calls skip a dead default.
const preferred: Partial<Record<NetworkId, string>> = {};

/**
 * Calls the network's endpoint, falling back to the other public endpoints on
 * transport failures (not on JSON-RPC errors, which are real answers).
 */
export async function rpc<T>(network: NetworkId, method: string, params?: unknown): Promise<{ result: T; url: string }> {
  const urls = getRpcUrls(network);
  const first = preferred[network];
  const ordered = first && urls.includes(first) ? [first, ...urls.filter((u) => u !== first)] : urls;
  let lastError: unknown;
  for (const url of ordered) {
    try {
      const result = await rpcCall<T>(url, method, params);
      preferred[network] = url;
      return { result, url };
    } catch (e) {
      lastError = e;
      if (e instanceof LookupError && e.message.startsWith('RPC error')) throw e;
    }
  }
  throw lastError;
}

export interface RawEntry {
  key: string;
  xdr: string;
  lastModifiedLedgerSeq?: number;
  liveUntilLedgerSeq?: number;
}

export interface GetLedgerEntriesResult {
  entries: RawEntry[] | null;
  latestLedger: number;
}

/* -------------------------------------------------------------- wasm parse */

async function customSections(bytes: Uint8Array, names: string[]): Promise<Record<string, Uint8Array | null>> {
  const out: Record<string, Uint8Array | null> = {};
  try {
    const mod = await WebAssembly.compile(bytes as BufferSource);
    // A WASM can carry several sections with the same name (stellar contract
    // build --meta appends its own contractmetav0 next to the SDK's), and each
    // is a complete XDR stream, so they are concatenated.
    for (const name of names) {
      out[name] = concat(WebAssembly.Module.customSections(mod, name).map((b) => new Uint8Array(b)));
    }
    return out;
  } catch {
    // Some engines refuse modules that use newer proposals; custom sections
    // are trivial to read by hand, so fall back to a direct scan.
    return scanCustomSections(bytes, names);
  }
}

function concat(parts: Uint8Array[]): Uint8Array | null {
  if (parts.length === 0) return null;
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function scanCustomSections(bytes: Uint8Array, names: string[]): Record<string, Uint8Array | null> {
  const out: Record<string, Uint8Array | null> = Object.fromEntries(names.map((n) => [n, null]));
  const leb = (pos: number): [number, number] => {
    let result = 0;
    let shift = 0;
    let b: number;
    do {
      b = bytes[pos++];
      result |= (b & 0x7f) << shift;
      shift += 7;
    } while (b & 0x80);
    return [result >>> 0, pos];
  };
  let pos = 8; // magic + version
  const decoder = new TextDecoder();
  while (pos < bytes.length) {
    const id = bytes[pos++];
    const [size, start] = leb(pos);
    const end = start + size;
    if (id === 0) {
      const [nameLen, nameStart] = leb(start);
      const name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLen));
      if (name in out) out[name] = concat([...(out[name] ? [out[name] as Uint8Array] : []), bytes.slice(nameStart + nameLen, end)]);
    }
    pos = end;
  }
  return out;
}

/* ------------------------------------------------------------ spec decode */

export type Obj = { readonly [key: string]: Json };
export const asObj = (v: Json | undefined): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
export const asArr = (v: Json | undefined): readonly Json[] => (Array.isArray(v) ? v : []);
export const asStr = (v: Json | undefined): string => (typeof v === 'string' ? unescapeSep51(v) : v == null ? '' : String(v));

/**
 * XDR strings come out of toJson() in SEP-51 escaped form: printable ASCII as
 * is, everything else as \n, \t, \r, \0, \\ or \xNN (raw UTF-8 bytes).
 * Undo that so doc comments keep their line breaks and non-ASCII text.
 */
export function unescapeSep51(s: string): string {
  if (!s.includes('\\')) return s;
  const bytes: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    if (ch !== 92 || i + 1 >= s.length) {
      bytes.push(ch);
      continue;
    }
    const next = s[i + 1];
    const simple: Record<string, number> = { '\\': 92, '0': 0, t: 9, n: 10, r: 13 };
    if (next in simple) {
      bytes.push(simple[next]);
      i += 1;
    } else if (next === 'x' && /^[0-9a-f]{2}$/i.test(s.slice(i + 2, i + 4))) {
      bytes.push(parseInt(s.slice(i + 2, i + 4), 16));
      i += 3;
    } else {
      bytes.push(ch);
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

function readSpec(entries: Json[]): ContractSpec {
  const spec: ContractSpec = { functions: [], types: [], errors: [], events: [] };
  for (const entry of entries) {
    const [kind, body] = Object.entries(asObj(entry))[0] ?? [];
    const b = asObj(body);
    switch (kind) {
      case 'function_v0':
        spec.functions.push({
          name: asStr(b.name),
          doc: asStr(b.doc),
          inputs: asArr(b.inputs).map((i) => ({ name: asStr(asObj(i).name), doc: asStr(asObj(i).doc), type: asObj(i).type })),
          outputs: [...asArr(b.outputs)],
        });
        break;
      case 'udt_struct_v0':
        spec.types.push({
          kind: 'struct',
          name: asStr(b.name),
          doc: asStr(b.doc),
          fields: asArr(b.fields).map((f) => ({ name: asStr(asObj(f).name), doc: asStr(asObj(f).doc), type: asObj(f).type })),
        });
        break;
      case 'udt_union_v0':
        spec.types.push({
          kind: 'union',
          name: asStr(b.name),
          doc: asStr(b.doc),
          cases: asArr(b.cases).map((c) => {
            const [caseKind, caseBody] = Object.entries(asObj(c))[0] ?? [];
            const cb = asObj(caseBody);
            return {
              name: asStr(cb.name),
              doc: asStr(cb.doc),
              types: caseKind === 'tuple_v0' ? [...asArr(cb.type)] : [],
            };
          }),
        });
        break;
      case 'udt_enum_v0':
      case 'udt_error_enum_v0': {
        const e: EnumSpec = {
          kind: kind === 'udt_enum_v0' ? 'enum' : 'error',
          name: asStr(b.name),
          doc: asStr(b.doc),
          cases: asArr(b.cases)
            .map((c) => ({ name: asStr(asObj(c).name), doc: asStr(asObj(c).doc), value: Number(asObj(c).value) }))
            .sort((x, y) => x.value - y.value),
        };
        if (e.kind === 'error') spec.errors.push(e);
        else spec.types.push(e);
        break;
      }
      case 'event_v0':
        spec.events.push({
          name: asStr(b.name),
          doc: asStr(b.doc),
          prefixTopics: asArr(b.prefix_topics).map(asStr),
          params: asArr(b.params).map((p) => ({
            name: asStr(asObj(p).name),
            doc: asStr(asObj(p).doc),
            type: asObj(p).type,
            location: asStr(asObj(p).location),
          })),
          dataFormat: asStr(b.data_format),
        });
        break;
      default:
        break;
    }
  }
  return spec;
}

/* ----------------------------------------------------------------- lookup */

function life(entry: RawEntry, latestLedger: number): EntryLife {
  const liveUntil = entry.liveUntilLedgerSeq ?? null;
  return {
    lastModifiedLedger: entry.lastModifiedLedgerSeq ?? null,
    liveUntilLedger: liveUntil,
    archived: liveUntil !== null && liveUntil < latestLedger,
  };
}

export interface WasmDetails {
  hash: string;
  /** null when the code entry was not returned (archived and evicted). */
  code: (EntryLife & { size: number; bytes: Uint8Array }) | null;
  spec: ContractSpec | null;
  meta: { key: string; val: string }[];
  protocol: { protocol: number; preRelease: number } | null;
  parseError: string | null;
}

// Parsed WASM by network + hash. A failed transaction, a diff and a contract
// page often need the same code, and it never changes for a given hash.
const wasmCache = new Map<string, Promise<WasmDetails>>();

export function fetchWasm(network: NetworkId, hash: string): Promise<WasmDetails> {
  const key = `${network}:${hash.toLowerCase()}`;
  let hit = wasmCache.get(key);
  if (!hit) {
    hit = loadWasm(network, hash.toLowerCase());
    wasmCache.set(key, hit);
    hit.catch(() => wasmCache.delete(key));
  }
  return hit;
}

async function loadWasm(network: NetworkId, hash: string): Promise<WasmDetails> {
  const { xdr } = await import('@stellar/stellar-sdk/base');
  const { result: codeRes } = await rpc<GetLedgerEntriesResult>(network, 'getLedgerEntries', {
    keys: [xdr.LedgerKey.fromJson({ contract_code: { hash } }).toXdr('base64')],
  });
  const codeEntry = codeRes.entries?.[0];
  if (!codeEntry) return { hash, code: null, spec: null, meta: [], protocol: null, parseError: null };

  const codeData = xdr.LedgerEntryData.fromXdr(codeEntry.xdr, 'base64');
  const bytes: Uint8Array = (codeData as unknown as { contractCode: { code: Uint8Array } }).contractCode.code;
  const code = { ...life(codeEntry, codeRes.latestLedger), size: bytes.length, bytes };

  let spec: ContractSpec | null = null;
  let meta: { key: string; val: string }[] = [];
  let protocol: { protocol: number; preRelease: number } | null = null;
  let parseError: string | null = null;

  try {
    const sections = await customSections(bytes, ['contractspecv0', 'contractmetav0', 'contractenvmetav0']);
    if (sections.contractspecv0) {
      spec = readSpec(xdr.decodeStream(xdr.ScSpecEntry, sections.contractspecv0).map((e) => e.toJson() as Json));
    }
    if (sections.contractmetav0) {
      meta = xdr
        .decodeStream(xdr.ScMetaEntry, sections.contractmetav0)
        .map((e) => asObj(asObj(e.toJson() as Json).sc_meta_v0))
        .map((m) => ({ key: asStr(m.key), val: asStr(m.val) }));
    }
    if (sections.contractenvmetav0) {
      for (const e of xdr.decodeStream(xdr.ScEnvMetaEntry, sections.contractenvmetav0)) {
        const v = asObj(asObj(e.toJson() as Json).sc_env_meta_kind_interface_version);
        if ('protocol' in v) protocol = { protocol: Number(v.protocol), preRelease: Number(v.pre_release ?? 0) };
      }
    }
  } catch (e) {
    parseError = e instanceof Error ? e.message : String(e);
  }
  return { hash, code, spec, meta, protocol, parseError };
}

export async function lookupContract(network: NetworkId, rawId: string): Promise<ContractInfo> {
  const problem = describeIdProblem(rawId);
  if (problem) throw new LookupError('invalid-id', problem);
  const contractId = normalizeId(rawId);

  // Loaded on demand so the XDR codec stays out of the home page bundle.
  const { xdr, StrKey } = await import('@stellar/stellar-sdk/base');

  if (!StrKey.isValidContract(contractId)) {
    throw new LookupError('invalid-id', 'The checksum does not match. Check for a mistyped or missing character.');
  }

  const [netRes, instanceRes, latestRes] = await Promise.all([
    rpc<{ passphrase: string; protocolVersion?: number }>(network, 'getNetwork'),
    rpc<GetLedgerEntriesResult>(network, 'getLedgerEntries', {
      keys: [
        xdr.LedgerKey.fromJson({
          contract_data: { contract: contractId, key: 'ledger_key_contract_instance', durability: 'persistent' },
        }).toXdr('base64'),
      ],
    }),
    rpc<{ sequence: number; protocolVersion: number }>(network, 'getLatestLedger'),
  ]);
  const rpcUrl = netRes.url;

  if (netRes.result.passphrase !== NETWORKS[network].passphrase) {
    throw new LookupError(
      'wrong-network',
      `The RPC endpoint serves a different network than ${NETWORKS[network].label.toLowerCase()}.`,
      `${rpcUrl} reports "${netRes.result.passphrase}"`,
    );
  }

  const latestLedger = instanceRes.result.latestLedger;
  const instanceEntry = instanceRes.result.entries?.[0];
  if (!instanceEntry) {
    throw new LookupError('not-found', `No contract instance with this ID on ${NETWORKS[network].label.toLowerCase()}.`);
  }

  const instanceJson = asObj(xdr.LedgerEntryData.fromXdr(instanceEntry.xdr, 'base64').toJson() as Json);
  const instance = asObj(asObj(asObj(instanceJson.contract_data).val).contract_instance);
  const storage = asArr(instance.storage).map((s) => ({ key: asObj(s).key, val: asObj(s).val }));
  const executableJson = instance.executable;

  const base = {
    network,
    contractId,
    rpcUrl,
    latestLedger,
    networkProtocol: Number(latestRes.result.protocolVersion ?? netRes.result.protocolVersion ?? 0) || null,
    fetchedAt: Date.now(),
    instance: { ...life(instanceEntry, latestLedger), storage },
  };

  const wasmHash = asStr(asObj(executableJson).wasm);
  if (!wasmHash) {
    return { ...base, executable: { kind: 'stellar-asset' } };
  }
  const wasm = await fetchWasm(network, wasmHash);
  return { ...base, executable: { kind: 'wasm', ...wasm } };
}

/* ---------------------------------------------------------------- helpers */

/** Stellar targets ~5 s ledgers; good enough for a "roughly when" estimate. */
export const SECONDS_PER_LEDGER = 5;

export function describeLedgersAhead(ledgers: number): string {
  const seconds = ledgers * SECONDS_PER_LEDGER;
  const days = seconds / 86400;
  if (days >= 2) return `about ${Math.round(days)} days`;
  const hours = seconds / 3600;
  if (hours >= 2) return `about ${Math.round(hours)} hours`;
  return `about ${Math.max(1, Math.round(seconds / 60))} minutes`;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  return `${(n / 1024).toFixed(1)} KiB`;
}
