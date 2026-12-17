// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// Decodes a transaction from Soroban RPC getTransaction: result codes,
// operations, contract calls decoded against each contract's spec, the host
// error from diagnostic events and a call tree. Everything shown comes from
// the RPC response or the contracts' own WASM.

import { NETWORKS, type NetworkId } from './networks';
import {
  LookupError,
  asArr,
  asObj,
  asStr,
  lookupContract,
  rpc,
  type ContractInfo,
  type EnumSpec,
  type FnSpec,
  type Json,
} from './soroban';
import { explainHostError, explainOpResult, explainTxResult, hostErrorLabel, type Explanation } from './errors';

export const TX_HASH = /^[0-9a-f]{64}$/i;

export interface DecodedArg {
  name: string | null;
  type: Json | null;
  value: Json;
}

export interface InvokeInfo {
  contractId: string;
  fn: string;
  args: DecodedArg[];
  spec: FnSpec | null;
  /** Why the arguments could not be named, when they could not. */
  specNote: string | null;
}

export interface OpInfo {
  index: number;
  type: string;
  source: string | null;
  summary: string;
  resultCode: string | null;
  result: Explanation | null;
  ok: boolean;
  invoke: InvokeInfo | null;
  hostFunction: string | null;
}

export interface HostErrorInfo {
  type: string;
  code: string | number;
  label: string;
  contractId: string | null;
  /** For Error(Contract, #N): the matching case in the contract's error enum. */
  contractCase: { enumName: string; name: string; doc: string } | null;
  contractNote: string | null;
  messages: string[];
  explanation: Explanation;
}

export interface CallNode {
  contractId: string;
  fn: string;
  args: DecodedArg[];
  returned: boolean;
  ret: Json | null;
  errors: { label: string; messages: string[] }[];
  logs: string[];
  children: CallNode[];
}

export interface TxInfo {
  network: NetworkId;
  hash: string;
  rpcUrl: string;
  status: 'SUCCESS' | 'FAILED';
  ledger: number;
  createdAt: number;
  feeBump: boolean;
  innerHash: string | null;
  source: string;
  feeSource: string | null;
  memo: string | null;
  maxFee: number;
  feeCharged: number;
  resourceFee: number | null;
  sorobanFees: { nonRefundable: number; refundable: number; rent: number } | null;
  declared: { instructions: number; readBytes: number; writeBytes: number; readEntries: number; writeEntries: number } | null;
  metrics: { name: string; value: string }[];
  txResult: { code: string; explanation: Explanation };
  ops: OpInfo[];
  hasDiagnostics: boolean;
  hostError: HostErrorInfo | null;
  callTree: CallNode[];
  returnValue: Json | null;
}

export type TxLookup =
  | { kind: 'found'; tx: TxInfo }
  | {
      kind: 'not-found';
      network: NetworkId;
      oldestLedger: number;
      oldestLedgerCloseTime: number;
      latestLedger: number;
      foundOn: NetworkId | null;
    };

interface RawTx {
  status: 'SUCCESS' | 'FAILED' | 'NOT_FOUND';
  latestLedger: number;
  oldestLedger: number;
  oldestLedgerCloseTime: string;
  ledger?: number;
  createdAt?: string;
  feeBump?: boolean;
  envelopeXdr?: string;
  resultXdr?: string;
  resultMetaXdr?: string;
  diagnosticEventsXdr?: string[];
  events?: { diagnosticEventsXdr?: string[] };
}

const firstKey = (v: Json | undefined): [string, Json] => {
  if (typeof v === 'string') return [v, null];
  const e = Object.entries(asObj(v))[0];
  return e ? [e[0], e[1]] : ['', null];
};

const num = (v: Json | undefined) => (v == null ? 0 : Number(v));

/* ------------------------------------------------------- spec lookup */

const contractCache = new Map<string, Promise<ContractInfo | null>>();

function contractFor(network: NetworkId, id: string): Promise<ContractInfo | null> {
  const key = `${network}:${id}`;
  let hit = contractCache.get(key);
  if (!hit) {
    hit = lookupContract(network, id).catch(() => null);
    contractCache.set(key, hit);
  }
  return hit;
}

function decodeArgs(args: readonly Json[], fn: FnSpec | null): DecodedArg[] {
  return args.map((value, i) => ({ name: fn?.inputs[i]?.name ?? null, type: fn?.inputs[i]?.type ?? null, value }));
}

function specNoteFor(info: ContractInfo | null, fnName: string, fn: FnSpec | null): string | null {
  if (fn) return null;
  if (!info) return 'The contract could not be read, so arguments are shown without names.';
  if (info.executable.kind === 'stellar-asset') return 'Stellar asset contract: built in, no spec to name arguments from.';
  if (!info.executable.spec) return 'The contract has no readable spec, so arguments are shown without names.';
  return `The current spec has no function "${fnName}". The contract may have been upgraded since this transaction.`;
}

/* --------------------------------------------------------------- main */

export async function lookupTransaction(network: NetworkId, rawHash: string): Promise<TxLookup> {
  const hash = rawHash.trim().toLowerCase();
  if (!TX_HASH.test(hash)) {
    throw new LookupError('invalid-id', 'A transaction hash is 64 hexadecimal characters.');
  }
  const { xdr, StrKey } = await import('@stellar/stellar-sdk/base');

  const { result: raw, url } = await rpc<RawTx>(network, 'getTransaction', { hash });

  if (raw.status === 'NOT_FOUND') {
    const other: NetworkId = network === 'testnet' ? 'mainnet' : 'testnet';
    let foundOn: NetworkId | null = null;
    try {
      const { result: o } = await rpc<RawTx>(other, 'getTransaction', { hash });
      if (o.status !== 'NOT_FOUND') foundOn = other;
    } catch {
      // The other network being unreachable does not change this answer.
    }
    return {
      kind: 'not-found',
      network,
      oldestLedger: raw.oldestLedger,
      oldestLedgerCloseTime: Number(raw.oldestLedgerCloseTime),
      latestLedger: raw.latestLedger,
      foundOn,
    };
  }

  /* envelope */
  const env = asObj(xdr.TransactionEnvelope.fromXdr(raw.envelopeXdr ?? '', 'base64').toJson() as Json);
  const [envKind, envBody] = firstKey(env);
  let tx: Record<string, Json>;
  let feeSource: string | null = null;
  let outerFee = 0;
  if (envKind === 'tx_fee_bump') {
    const fb = asObj(asObj(envBody).tx);
    feeSource = asStr(fb.fee_source);
    outerFee = num(fb.fee);
    tx = { ...asObj(asObj(asObj(asObj(fb.inner_tx).tx).tx)) };
  } else {
    tx = { ...asObj(asObj(envBody).tx) };
  }
  const operations = asArr(tx.operations);
  const resourcesExt = asObj(asObj(tx.ext).v1);
  const resources = asObj(resourcesExt.resources);
  const footprint = asObj(resources.footprint);

  /* result */
  const result = asObj(xdr.TransactionResult.fromXdr(raw.resultXdr ?? '', 'base64').toJson() as Json);
  let [txCode, txBody] = firstKey(result.result);
  let innerHash: string | null = null;
  let opResults: readonly Json[] = asArr(txBody);
  if (txCode === 'tx_fee_bump_inner_failed' || txCode === 'tx_fee_bump_inner_success') {
    innerHash = asStr(asObj(txBody).transaction_hash);
    const [innerCode, innerBody] = firstKey(asObj(asObj(txBody).result).result);
    opResults = asArr(innerBody);
    if (txCode === 'tx_fee_bump_inner_failed' && innerCode) txCode = `${txCode}`;
  }

  /* meta: soroban fees and return value */
  let sorobanFees: TxInfo['sorobanFees'] = null;
  let returnValue: Json | null = null;
  try {
    const meta = asObj(xdr.TransactionMeta.fromXdr(raw.resultMetaXdr ?? '', 'base64').toJson() as Json);
    const [, metaBody] = firstKey(meta);
    const sm = asObj(asObj(metaBody).soroban_meta);
    const ext = asObj(asObj(sm.ext).v1);
    if (Object.keys(ext).length) {
      sorobanFees = {
        nonRefundable: num(ext.total_non_refundable_resource_fee_charged),
        refundable: num(ext.total_refundable_resource_fee_charged),
        rent: num(ext.rent_fee_charged),
      };
    }
    returnValue = (sm.return_value as Json) ?? null;
  } catch {
    // Meta is optional for the decoder; fees from the result still show.
  }

  /* diagnostic events */
  const diagXdr = raw.diagnosticEventsXdr ?? raw.events?.diagnosticEventsXdr ?? [];
  const diag = diagXdr.map((d) => asObj(xdr.DiagnosticEvent.fromXdr(d, 'base64').toJson() as Json));

  const contractIdFrom = (v: Json): string => {
    const o = asObj(v);
    if (typeof o.address === 'string') return o.address;
    if (typeof o.bytes === 'string' && /^[0-9a-f]{64}$/i.test(o.bytes)) {
      const bytes = new Uint8Array(32);
      for (let i = 0; i < 32; i++) bytes[i] = parseInt(o.bytes.slice(i * 2, i * 2 + 2), 16);
      return StrKey.encodeContract(bytes as never);
    }
    return '';
  };

  const metrics: TxInfo['metrics'] = [];
  const roots: CallNode[] = [];
  const stack: CallNode[] = [];
  let firstError: { type: string; code: string | number; contractId: string | null; messages: string[] } | null = null;

  const messagesOf = (data: Json): string[] => {
    const strings: string[] = [];
    const walk = (v: Json) => {
      const [k, inner] = firstKey(v);
      if (k === 'string') strings.push(asStr(inner));
      else if (k === 'vec') asArr(inner).forEach(walk);
    };
    walk(data);
    return strings;
  };

  for (const d of diag) {
    const event = asObj(d.event);
    const body = asObj(asObj(event.body).v0);
    const topics = asArr(body.topics);
    const data = body.data as Json;
    const kind = asStr(asObj(topics[0]).symbol);
    const top = stack[stack.length - 1];
    if (kind === 'fn_call') {
      const node: CallNode = {
        contractId: contractIdFrom(topics[1]),
        fn: asStr(asObj(topics[2]).symbol),
        args: decodeArgs(firstKey(data)[0] === 'vec' ? asArr(asObj(data).vec) : data == null || data === 'void' ? [] : [data], null),
        returned: false,
        ret: null,
        errors: [],
        logs: [],
        children: [],
      };
      if (top) top.children.push(node);
      else roots.push(node);
      stack.push(node);
    } else if (kind === 'fn_return') {
      if (top) {
        top.returned = true;
        top.ret = data;
        stack.pop();
      }
    } else if (kind === 'error') {
      const [type, code] = firstKey(asObj(topics[1]).error);
      const messages = messagesOf(data);
      const label = hostErrorLabel(type, typeof code === 'number' ? code : asStr(code));
      if (top) top.errors.push({ label, messages });
      if (!firstError) {
        firstError = {
          type,
          code: typeof code === 'number' ? code : asStr(code),
          contractId: typeof event.contract_id === 'string' ? event.contract_id : (top?.contractId ?? null),
          messages,
        };
      } else if (firstError.type === type) {
        firstError.messages.push(...messages.filter((m) => !firstError!.messages.includes(m)));
      }
    } else if (kind === 'log') {
      const text = messagesOf(data).join(' ');
      if (top && text) top.logs.push(text);
    } else if (kind === 'core_metrics') {
      const name = asStr(asObj(topics[1]).symbol);
      const [, v] = firstKey(data);
      if (name) metrics.push({ name, value: asStr(v) });
    }
  }

  /* specs for every contract involved (top-level calls, call tree, error) */
  const ids = new Set<string>();
  operations.forEach((op) => {
    const inv = asObj(asObj(asObj(asObj(op).body).invoke_host_function).host_function).invoke_contract;
    const id = asStr(asObj(inv).contract_address);
    if (id.startsWith('C')) ids.add(id);
  });
  const collect = (n: CallNode) => {
    if (n.contractId.startsWith('C')) ids.add(n.contractId);
    n.children.forEach(collect);
  };
  roots.forEach(collect);
  if (firstError?.contractId) ids.add(firstError.contractId);
  const infos = new Map<string, ContractInfo | null>();
  await Promise.all([...ids].slice(0, 12).map(async (id) => infos.set(id, await contractFor(network, id))));
  const specFn = (id: string, fn: string) => {
    const info = infos.get(id);
    return info?.executable.kind === 'wasm' ? (info.executable.spec?.functions.find((f) => f.name === fn) ?? null) : null;
  };
  const nameArgs = (n: CallNode) => {
    const f = specFn(n.contractId, n.fn);
    if (f) n.args = decodeArgs(n.args.map((a) => a.value), f);
    n.children.forEach(nameArgs);
  };
  roots.forEach(nameArgs);

  /* operations */
  const ops: OpInfo[] = operations.map((op, index) => {
    const o = asObj(op);
    const [type, body] = firstKey(o.body);
    const res = opResults[index];
    let resultCode: string | null = null;
    if (res !== undefined) {
      const [rk, rv] = firstKey(res);
      if (rk === 'op_inner') {
        const [, inner] = firstKey(rv);
        resultCode = typeof inner === 'string' ? inner : firstKey(inner)[0] || null;
      } else {
        resultCode = rk;
      }
    }
    let invoke: InvokeInfo | null = null;
    let hostFunction: string | null = null;
    let summary = '';
    if (type === 'invoke_host_function') {
      const [hf, hfBody] = firstKey(asObj(body).host_function);
      hostFunction = hf;
      if (hf === 'invoke_contract') {
        const b = asObj(hfBody);
        const contractId = asStr(b.contract_address);
        const fnName = asStr(b.function_name);
        const fn = specFn(contractId, fnName);
        invoke = {
          contractId,
          fn: fnName,
          args: decodeArgs(asArr(b.args), fn),
          spec: fn,
          specNote: specNoteFor(infos.get(contractId) ?? null, fnName, fn),
        };
        summary = `${fnName}() on ${contractId}`;
      } else if (hf.startsWith('create_contract')) {
        summary = 'Deploy a contract';
      } else if (hf === 'upload_contract_wasm') {
        summary = 'Upload contract WASM';
      } else {
        summary = hf.replace(/_/g, ' ');
      }
    } else if (type === 'payment') {
      const b = asObj(body);
      const [assetKind, assetBody] = firstKey(b.asset);
      const code = assetKind === 'native' ? 'XLM' : asStr(asObj(assetBody).asset_code);
      summary = `${(num(b.amount) / 1e7).toLocaleString('en-US', { maximumFractionDigits: 7 })} ${code} to ${asStr(b.destination)}`;
    } else if (type === 'create_account') {
      const b = asObj(body);
      summary = `Create ${asStr(b.destination)} with ${(num(b.starting_balance) / 1e7).toLocaleString('en-US')} XLM`;
    } else if (type === 'extend_footprint_ttl') {
      summary = `Extend TTL by ${num(asObj(body).extend_to)} ledgers`;
    } else if (type === 'restore_footprint') {
      summary = 'Restore archived entries in the footprint';
    }
    return {
      index,
      type,
      source: o.source_account ? asStr(o.source_account) : null,
      summary,
      resultCode,
      result: resultCode ? explainOpResult(type, resultCode) : null,
      ok: resultCode === null ? raw.status === 'SUCCESS' : resultCode === 'success',
      invoke,
      hostFunction,
    };
  });

  /* host error, mapped to the contract's error enum where possible */
  let hostError: HostErrorInfo | null = null;
  if (firstError) {
    const fe = firstError as { type: string; code: string | number; contractId: string | null; messages: string[] };
    let contractCase: HostErrorInfo['contractCase'] = null;
    let contractNote: string | null = null;
    if (fe.type === 'contract' && typeof fe.code === 'number') {
      const info = fe.contractId ? infos.get(fe.contractId) : null;
      const errors: EnumSpec[] = info?.executable.kind === 'wasm' ? (info.executable.spec?.errors ?? []) : [];
      for (const e of errors) {
        const c = e.cases.find((x) => x.value === fe.code);
        if (c) {
          contractCase = { enumName: e.name, name: c.name, doc: c.doc };
          break;
        }
      }
      if (!contractCase) {
        contractNote = !info
          ? 'The contract could not be read to name this code.'
          : errors.length === 0
            ? 'The contract’s spec declares no error enum, so the code cannot be named.'
            : `No case with code ${fe.code} in the contract’s current error enums. It may have been renumbered by an upgrade.`;
      }
    }
    hostError = {
      type: fe.type,
      code: fe.code,
      label: hostErrorLabel(fe.type, fe.code),
      contractId: fe.contractId,
      contractCase,
      contractNote,
      messages: fe.messages.filter((m) => !/^escalating /.test(m)),
      explanation: explainHostError(fe.type, fe.code),
    };
  }

  const memoRaw = tx.memo;
  const [memoKind, memoBody] = firstKey(memoRaw as Json);
  const memo = memoKind && memoKind !== 'none' ? `${memoKind}: ${asStr(memoBody)}` : null;

  return {
    kind: 'found',
    tx: {
      network,
      hash,
      rpcUrl: url,
      status: raw.status,
      ledger: raw.ledger ?? 0,
      createdAt: Number(raw.createdAt ?? 0),
      feeBump: !!raw.feeBump || envKind === 'tx_fee_bump',
      innerHash,
      source: asStr(tx.source_account),
      feeSource,
      memo,
      maxFee: outerFee || num(tx.fee),
      feeCharged: num(result.fee_charged),
      resourceFee: resourcesExt.resource_fee != null ? num(resourcesExt.resource_fee) : null,
      sorobanFees,
      declared: Object.keys(resources).length
        ? {
            instructions: num(resources.instructions),
            readBytes: num(resources.disk_read_bytes ?? resources.read_bytes),
            writeBytes: num(resources.write_bytes),
            readEntries: asArr(footprint.read_only).length,
            writeEntries: asArr(footprint.read_write).length,
          }
        : null,
      metrics,
      txResult: { code: txCode, explanation: explainTxResult(txCode) },
      ops,
      hasDiagnostics: diag.length > 0,
      hostError,
      callTree: roots,
      returnValue,
    },
  };
}

export function networkLabel(n: NetworkId) {
  return NETWORKS[n].label.toLowerCase();
}
