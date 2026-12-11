// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// Maps result codes and host error events to a cause from the taxonomy.
// Ordered, deterministic rules: the same inputs always give the same cause.

import { StrKey } from '@stellar/stellar-sdk';
import type { CallSite, ContractErrorInfo, FailureCause, HostErrorInfo } from './analysis.js';
import { NATIVE_SAC, classicAsset } from './assets.js';
import type { NormalizedEvent } from './events.js';
import { causeDefinition, fill, type CauseCode } from './taxonomy.js';
import { arm, arr, obj, scSymbol, shortAddress, str, type Json, type JsonObject } from './xdr.js';

/** Contract error names from contract specs, keyed by contract ID, then error code. */
export type ContractErrorDirectory = Record<string, Record<number, { name: string; description?: string | null }>>;

export interface ClassifyContext {
  operations: JsonObject[];
  events: NormalizedEvent[];
  contractErrors: ContractErrorDirectory;
  /** Display names for contracts, e.g. from a protocol catalog. */
  contractNames: Record<string, string>;
  /** Asset codes for token contracts, e.g. "USDC". */
  assetCodes: Record<string, string>;
}

/**
 * Stellar Asset Contract errors have fixed meanings. The host's diagnostic
 * message identifies them, so this works for every asset's contract.
 */
const SAC_ERRORS: { code: number; message: RegExp; cause: CauseCode }[] = [
  { code: 10, message: /resulting balance is not within the allowed range/, cause: 'insufficient_balance' },
  { code: 11, message: /balance is deauthorized/, cause: 'not_authorized_asset' },
  { code: 13, message: /trustline entry is missing/, cause: 'no_trustline' },
  { code: 9, message: /allowance/, cause: 'allowance_too_low' },
];

interface Draft {
  code: CauseCode;
  resultCodes: string[];
  operationIndex: number | null;
  params: Record<string, string | undefined>;
  developer: string;
  contractError?: ContractErrorInfo;
  hostError?: HostErrorInfo;
  callSite?: CallSite;
  deeper?: boolean;
}

/* ---------------------------------------------------- transaction result */

const TX_CODES: Record<string, [CauseCode, Record<string, string>?]> = {
  tx_bad_seq: ['bad_sequence'],
  tx_bad_min_seq_age_or_gap: ['bad_sequence'],
  tx_too_early: ['time_bounds', { when: 'before it became valid' }],
  tx_too_late: ['time_bounds', { when: 'after it expired' }],
  tx_insufficient_fee: ['fee_too_low'],
  tx_insufficient_balance: ['fee_unaffordable'],
  tx_bad_auth: ['auth_missing_signature'],
  tx_bad_auth_extra: ['auth_missing_signature'],
  tx_no_account: ['account_missing', { role: 'source' }],
  tx_malformed: ['malformed'],
  tx_missing_operation: ['malformed'],
  tx_not_supported: ['malformed'],
  tx_bad_sponsorship: ['malformed'],
  tx_soroban_invalid: ['malformed'],
};

/** Classifies a failed transaction from its TransactionResult JSON. */
export function classifyResult(result: Json, ctx: ClassifyContext): FailureCause {
  // Results with no body (tx_bad_seq, tx_too_late, ...) decode to a bare
  // string, so the arm is read from the value itself, not from an object.
  let [code, body] = arm(obj(result).result);
  const codes = [code];
  if (code === 'tx_fee_bump_inner_failed') {
    [code, body] = arm(obj(obj(body).result).result);
    codes.push(code);
  }

  if (code === 'tx_failed') {
    const ops = arr(body);
    for (let i = 0; i < ops.length; i++) {
      const draft = classifyOpResult(ops[i] ?? null, i, ctx);
      if (draft) return finish({ ...draft, resultCodes: [...codes, ...draft.resultCodes] }, ctx);
    }
    return finish({ code: 'unknown', resultCodes: codes, operationIndex: null, params: { detail: codes.join(' / ') }, developer: codes.join(' / '), deeper: true }, ctx);
  }

  const mapped = TX_CODES[code];
  if (mapped) {
    return finish({ code: mapped[0], resultCodes: codes, operationIndex: null, params: { detail: code, ...(mapped[1] ?? {}) }, developer: `Transaction result ${code}` }, ctx);
  }
  return finish({ code: 'unknown', resultCodes: codes, operationIndex: null, params: { detail: code }, developer: `Transaction result ${code}`, deeper: true }, ctx);
}

/* ----------------------------------------------------- operation result */

const OP_LEVEL: Record<string, [CauseCode, Record<string, string>?]> = {
  op_bad_auth: ['auth_missing_signature'],
  op_no_account: ['account_missing', { role: 'source' }],
  op_not_supported: ['malformed'],
  op_too_many_subentries: ['account_entry_limit'],
  op_exceeded_work_limit: ['resource_limit_exceeded', { resource: 'work' }],
  op_too_many_sponsoring: ['malformed'],
};

function classifyOpResult(v: Json, index: number, ctx: ClassifyContext): Draft | null {
  const [level, body] = arm(v);
  if (level !== 'op_inner') {
    const m = OP_LEVEL[level];
    return {
      code: m ? m[0] : 'unknown',
      resultCodes: [level],
      operationIndex: index,
      params: { detail: level, ...(m?.[1] ?? {}) },
      developer: `Operation ${index} result ${level}`,
    };
  }
  const [opType, opRes] = arm(body);
  // Success is either the string "success" or an object with a "success" arm.
  const [resCode] = arm(opRes);
  if (resCode === 'success') return null;
  const full = `${opType}.${resCode}`;
  const op = obj(ctx.operations[index]);
  const opBody = obj(arm(op.body)[1]);

  if (opType === 'invoke_host_function' || opType === 'extend_footprint_ttl' || opType === 'restore_footprint') {
    return classifySoroban(resCode, index, full, ctx);
  }

  const assets = opAssets(opType, opBody);
  const base = { resultCodes: [full], operationIndex: index, developer: `Operation ${index} (${opType}) failed: ${resCode}` };
  const suffix = (s: string) => resCode === s || resCode.endsWith(`_${s}`);

  if (suffix('underfunded')) return { ...base, code: 'insufficient_balance', params: { asset: assets.sending } };
  if (opType === 'create_account' && resCode === 'low_reserve') return { ...base, code: 'starting_balance_too_low', params: {} };
  if (opType === 'create_claimable_balance' && resCode === 'no_trust') return { ...base, code: 'no_trustline', params: { role: 'sending', asset: assets.sending } };
  if (resCode === 'buy_no_trust') return { ...base, code: 'no_trustline', params: { role: 'buying', asset: assets.receiving } };
  if (resCode === 'src_no_trust' || resCode === 'sell_no_trust') return { ...base, code: 'no_trustline', params: { role: 'sending', asset: assets.sending } };
  if (suffix('no_trust')) return { ...base, code: 'no_trustline', params: { role: 'receiving', asset: assets.receiving } };
  if (suffix('line_full')) return { ...base, code: 'trustline_limit', params: { asset: assets.receiving } };
  if (suffix('not_authorized')) return { ...base, code: 'not_authorized_asset', params: { asset: resCode.startsWith('src') || resCode.startsWith('sell') ? assets.sending : assets.receiving } };
  if (suffix('no_destination')) return { ...base, code: 'account_missing', params: { role: 'receiving' } };
  if (suffix('no_issuer')) return { ...base, code: 'account_missing', params: { role: 'asset issuer' } };
  if (suffix('low_reserve')) return { ...base, code: 'below_min_reserve', params: {} };
  if (suffix('over_sendmax') || suffix('under_destmin')) return { ...base, code: 'slippage_exceeded', params: {} };
  if (suffix('too_few_offers')) return { ...base, code: 'liquidity_insufficient', params: {} };
  if (suffix('cross_self')) return { ...base, code: 'offer_cross_self', params: {} };
  if (resCode === 'not_found' && /offer/.test(opType)) return { ...base, code: 'offer_not_found', params: {} };
  if (suffix('already_exist')) return { ...base, code: 'account_exists', params: {} };
  if (suffix('malformed')) return { ...base, code: 'malformed', params: { detail: full } };
  return { ...base, code: 'unknown', params: { detail: full }, deeper: true };
}

function opAssets(type: string, body: JsonObject): { sending: string; receiving: string } {
  const code = (v: Json | undefined) => classicAsset(v).code;
  switch (type) {
    case 'payment':
      return { sending: code(body.asset), receiving: code(body.asset) };
    case 'path_payment_strict_receive':
    case 'path_payment_strict_send':
      return { sending: code(body.send_asset), receiving: code(body.dest_asset) };
    case 'manage_sell_offer':
    case 'manage_buy_offer':
    case 'create_passive_sell_offer':
      return { sending: code(body.selling), receiving: code(body.buying) };
    case 'create_account':
      return { sending: 'XLM', receiving: 'XLM' };
    case 'create_claimable_balance':
      return { sending: code(body.asset), receiving: code(body.asset) };
    default:
      return { sending: 'the asset', receiving: 'the asset' };
  }
}

/* ------------------------------------------------------------ Soroban */

function classifySoroban(resCode: string, index: number, full: string, ctx: ClassifyContext): Draft {
  const base = { resultCodes: [full], operationIndex: index };
  switch (resCode) {
    case 'resource_limit_exceeded':
      return { ...base, code: 'resource_limit_exceeded', params: { resource: 'CPU, memory or I/O' }, developer: 'The call exceeded the resources declared in the transaction (instructions, read/write bytes or entries).' };
    case 'entry_archived':
      return { ...base, code: 'entry_archived', params: {}, developer: 'An entry in the footprint is archived; restore it with RestoreFootprint.' };
    case 'insufficient_refundable_fee':
      return { ...base, code: 'resource_fee_too_low', params: {}, developer: 'The refundable resource fee did not cover rent and events.' };
    case 'malformed':
      return { ...base, code: 'malformed', params: { detail: full }, developer: full };
    case 'trapped':
    default: {
      const fromEvents = hostErrorFromEvents(ctx, outerCall(ctx, index));
      if (fromEvents) return { ...fromEvents, resultCodes: [full, ...fromEvents.resultCodes], operationIndex: index };
      return {
        ...base,
        code: 'host_error',
        params: { detail: 'the contract call trapped, and this result carries no diagnostic events' },
        developer: `${full}: no diagnostic events available; replay the transaction for the cause.`,
        deeper: true,
      };
    }
  }
}

/** Finds the first host error event and maps it to a cause. */
export function hostErrorFromEvents(ctx: ClassifyContext, outer?: CallSite): Draft | null {
  const events = ctx.events;
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (!e || scSymbol(e.topics[0]) !== 'error') continue;
    const [k, b] = arm(e.topics[1]);
    if (k !== 'error') continue;
    const [type, code] = arm(b);
    const message = errorMessage(e.data);
    const callSite = e.contractId ? { contractId: e.contractId, function: callerFunction(events, i, e.contractId) } : undefined;
    return draftFromHostError(type, code, message, callSite, ctx, outer);
  }
  return null;
}

/** The contract and function an operation invokes, for "during swap on …" context. */
export function outerCall(ctx: ClassifyContext, index: number): CallSite | undefined {
  const [kind, b] = arm(obj(ctx.operations[index]).body);
  if (kind !== 'invoke_host_function') return undefined;
  const [hk, hb] = arm(obj(obj(b).host_function));
  if (hk !== 'invoke_contract') return undefined;
  const ic = obj(hb);
  const contractId = str(ic.contract_address);
  return contractId ? { contractId, function: str(ic.function_name) } : undefined;
}

/** Parses "Error(Contract, #3)" style text, as returned in simulation error strings. */
export function hostErrorFromText(text: string, ctx: ClassifyContext, contractId?: string, outer?: CallSite): Draft | null {
  const m = /Error\((\w+),\s*#?(\w+)\)/.exec(text);
  if (!m) return null;
  const type = toSnake(m[1] ?? '');
  const raw = m[2] ?? '';
  const code: Json = type === 'contract' ? Number(raw) : toSnake(raw);
  return draftFromHostError(type, code, null, contractId ? { contractId, function: null } : undefined, ctx, outer);
}

function draftFromHostError(type: string, code: Json, message: string | null, callSite: CallSite | undefined, ctx: ClassifyContext, outer?: CallSite): Draft {
  const host: HostErrorInfo = { type, code: String(code), message };
  const contract = callSite?.contractId ?? '';
  const assetCode = ctx.assetCodes[contract] ?? NATIVE_SAC[contract];
  const contractLabel = ctx.contractNames[contract] ?? (assetCode ? `The ${assetCode} token contract` : contract ? `Contract ${shortAddress(contract)}` : 'The contract');
  const where = callSite?.function ? `${contractLabel}.${callSite.function}` : contractLabel;
  // When the failing contract is not the one the user called, say where it happened.
  const nested = outer && outer.contractId !== contract;
  const outerLabel = outer ? ctx.contractNames[outer.contractId] ?? shortAddress(outer.contractId) : '';
  const via = nested ? ` during ${outer?.function ?? 'the call'} on ${outerLabel}` : '';
  const chain = nested ? ` (called from ${outerLabel}.${outer?.function ?? '?'})` : '';
  const base = { resultCodes: [`Error(${type}, ${String(code)})`], operationIndex: null, hostError: host, callSite };

  if (type === 'contract' && typeof code === 'number' && message) {
    const sac = SAC_ERRORS.find((e) => e.code === code && e.message.test(message));
    if (sac) {
      return {
        ...base,
        code: sac.cause,
        // Without a known code, phrase around it: "enough of this token", "added this token".
        params: { asset: assetCode ?? (sac.cause === 'insufficient_balance' ? 'of this token' : 'this token'), role: '' },
        developer: `Stellar Asset Contract ${shortAddress(contract)}${callSite?.function ? `.${callSite.function}` : ''} returned Error(Contract, #${code}) - ${message}${chain}`,
      };
    }
  }

  if (type === 'contract' && typeof code === 'number') {
    const known = ctx.contractErrors[contract]?.[code];
    const contractError: ContractErrorInfo = { contractId: contract, code, name: known?.name ?? null, description: known?.description ?? null };
    return {
      ...base,
      code: 'contract_error',
      contractError,
      params: {
        contract: contractLabel,
        error: known ? `${known.name} (#${code})` : `#${code}`,
        description: `${known?.description ? `: ${known.description}` : ''}${via}`,
      },
      developer: `${where} returned Error(Contract, #${code})${known ? ` ${known.name}` : ''}${message ? ` - ${message}` : ''}${chain}`,
      deeper: !known,
    };
  }
  const detail = message ?? `Error(${type}, ${String(code)})`;
  switch (type) {
    case 'budget':
      return { ...base, code: 'resource_limit_exceeded', params: { resource: 'CPU or memory' }, developer: `${where}: host budget exceeded (${String(code)})${message ? ` - ${message}` : ''}` };
    case 'auth':
      if (message && /expired/.test(message)) {
        return { ...base, code: 'auth_expired', params: {}, developer: `${where}: authorization expired (${String(code)}) - ${message}${chain}` };
      }
      if (message && /nonce already exists/.test(message)) {
        return { ...base, code: 'auth_already_used', params: {}, developer: `${where}: authorization nonce already used (${String(code)}) - ${message}${chain}` };
      }
      return { ...base, code: 'auth_failed', params: {}, developer: `${where}: authorization failed (${String(code)})${message ? ` - ${message}` : ''}` };
    case 'storage':
      if (message && /outside of the footprint/.test(message)) {
        return { ...base, code: 'footprint_mismatch', params: {}, developer: `${where}: ${message}${chain}` };
      }
      return { ...base, code: 'storage_error', params: {}, developer: `${where}: storage error (${String(code)})${message ? ` - ${message}` : ''}` };
    case 'crypto':
      // Failed signature checks (ed25519, secp256r1 in custom accounts) are authorization problems.
      if (message && /verification|signature/i.test(message)) {
        return { ...base, code: 'auth_bad_signature', params: {}, developer: `${where}: ${message}${chain}` };
      }
      return { ...base, code: 'host_error', params: { detail }, developer: `${where}: Error(${type}, ${String(code)})${message ? ` - ${message}` : ''}`, deeper: true };
    case 'wasm_vm':
      return { ...base, code: 'contract_trap', params: { contract: contractLabel, detail: trapDetail(message, code) }, developer: `${where}: ${message ?? `WASM trap (${String(code)})`}`, deeper: true };
    default:
      return { ...base, code: 'host_error', params: { detail }, developer: `${where}: Error(${type}, ${String(code)})${message ? ` - ${message}` : ''}`, deeper: true };
  }
}

function trapDetail(message: string | null, code: Json): string {
  if (message && /UnreachableCodeReached/i.test(message)) return 'a panic';
  if (message && /overflow/i.test(message)) return 'an arithmetic overflow';
  return message ?? String(code);
}

function errorMessage(data: Json): string | null {
  const [k, b] = arm(data);
  if (k === 'string') return String(b);
  if (k === 'vec') {
    for (const item of arr(b)) {
      const [ik, ib] = arm(item);
      if (ik === 'string') return String(ib);
    }
  }
  return null;
}

/** The function of the innermost open call into `contractId` before event `at`. */
function callerFunction(events: NormalizedEvent[], at: number, contractId: string): string | null {
  for (let i = at - 1; i >= 0; i--) {
    const e = events[i];
    if (!e || scSymbol(e.topics[0]) !== 'fn_call') continue;
    const [bk, bb] = arm(e.topics[1]);
    const target = bk === 'bytes' ? hexToContract(String(bb)) : bk === 'address' ? String(bb) : null;
    if (target === contractId) return scSymbol(e.topics[2]);
  }
  return null;
}

function hexToContract(hex: string): string | null {
  if (!/^[0-9a-f]{64}$/i.test(hex)) return null;
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return StrKey.encodeContract(bytes as never);
}

const toSnake = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();

/* -------------------------------------------------------------- finish */

export function finish(d: Draft, ctx: ClassifyContext): FailureCause {
  void ctx;
  const def = causeDefinition(d.code);
  const params = { asset: 'the asset', role: 'receiving', resource: 'resources', contract: 'The contract', detail: d.params.detail, ...d.params };
  const cause: FailureCause = {
    code: d.code,
    category: def.category,
    title: fill(def.title, params),
    message: fill(def.message, params),
    action: fill(def.action, params),
    developer: d.developer,
    operationIndex: d.operationIndex,
    resultCodes: d.resultCodes,
    deeperAnalysisAvailable: d.deeper ?? false,
  };
  if (d.contractError) cause.contractError = d.contractError;
  if (d.hostError) cause.hostError = d.hostError;
  if (d.callSite) cause.callSite = d.callSite;
  return cause;
}

export type { Draft as CauseDraft };
