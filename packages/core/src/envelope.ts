// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import type { AuthGrant, InvocationNode, OperationSummary } from './analysis.js';
import { NATIVE_SAC, classicAsset, classicAmount, type TokenDirectory } from './assets.js';
import { arm, arr, formatAmount, obj, scAddress, scInt, scValDisplay, shortAddress, str, type Json, type JsonObject } from './xdr.js';

export interface ParsedEnvelope {
  /** Transaction source. */
  source: string;
  /** Account paying the fee (the fee source for fee bumps). */
  feePayer: string;
  /** Max fee the payer agreed to (outer fee for fee bumps). */
  maxFee: string | null;
  resourceFee: string | null;
  operations: JsonObject[];
  /** The inner transaction's JSON. */
  tx: JsonObject;
}

export function parseEnvelope(env: Json): ParsedEnvelope {
  const [kind, body] = arm(env);
  let tx: JsonObject;
  let feePayer: string | null = null;
  let maxFee: string | null = null;
  if (kind === 'tx_fee_bump') {
    const fb = obj(obj(body).tx);
    feePayer = str(fb.fee_source);
    maxFee = str(fb.fee);
    tx = obj(obj(obj(fb.inner_tx).tx).tx);
  } else {
    // tx (v1) and tx_v0 share the fields used here, except the source key.
    tx = obj(obj(body).tx);
  }
  const source = str(tx.source_account) ?? str(tx.source_account_ed25519) ?? '';
  const ext = obj(obj(tx.ext).v1);
  return {
    source,
    feePayer: feePayer ?? source,
    maxFee: maxFee ?? str(tx.fee),
    resourceFee: str(ext.resource_fee),
    operations: arr(tx.operations).map(obj),
    tx,
  };
}

/* ---------------------------------------------------------- operations */

export function summarizeOperations(p: ParsedEnvelope, tokens: TokenDirectory = {}): OperationSummary[] {
  return p.operations.map((op, index) => {
    const source = str(op.source_account) ?? p.source;
    const [type, b] = arm(op.body);
    const body = obj(b);
    const base: OperationSummary = { index, type, source, summary: humanize(type) };
    const dest = str(body.destination);
    if (dest) base.destination = dest;
    switch (type) {
      case 'payment': {
        const asset = classicAsset(body.asset);
        base.summary = `Pay ${classicAmount(body.amount)} ${asset.code} to ${shortAddress(str(body.destination) ?? '')}`;
        break;
      }
      case 'create_account':
        base.summary = `Create account ${shortAddress(str(body.destination) ?? '')} with ${classicAmount(body.starting_balance)} XLM`;
        break;
      case 'path_payment_strict_receive': {
        const send = classicAsset(body.send_asset);
        const dest = classicAsset(body.dest_asset);
        base.summary = `Send at most ${classicAmount(body.send_max)} ${send.code} so ${shortAddress(str(body.destination) ?? '')} receives ${classicAmount(body.dest_amount)} ${dest.code}`;
        break;
      }
      case 'path_payment_strict_send': {
        const send = classicAsset(body.send_asset);
        const dest = classicAsset(body.dest_asset);
        base.summary = `Send ${classicAmount(body.send_amount)} ${send.code} so ${shortAddress(str(body.destination) ?? '')} receives at least ${classicAmount(body.dest_min)} ${dest.code}`;
        break;
      }
      case 'change_trust': {
        const [lk, lb] = arm(body.line);
        const code = lk === 'pool_share' ? 'a liquidity pool share' : classicAsset({ [lk]: lb }).code;
        base.summary = str(body.limit) === '0' ? `Remove ${code}` : `Add ${code}`;
        break;
      }
      case 'manage_sell_offer':
      case 'manage_buy_offer':
      case 'create_passive_sell_offer': {
        const selling = classicAsset(body.selling);
        const buying = classicAsset(body.buying);
        const amount = classicAmount(type === 'manage_buy_offer' ? body.buy_amount : body.amount);
        base.summary = str(body.offer_id) && str(body.offer_id) !== '0' && amount === '0'
          ? `Cancel offer ${str(body.offer_id)}`
          : type === 'manage_buy_offer'
            ? `Offer to buy ${amount} ${buying.code} with ${selling.code}`
            : `Offer to sell ${amount} ${selling.code} for ${buying.code}`;
        break;
      }
      case 'invoke_host_function': {
        const [hk, hb] = arm(obj(body.host_function));
        if (hk === 'invoke_contract') {
          const ic = obj(hb);
          const contractId = str(ic.contract_address) ?? '';
          const fn = str(ic.function_name) ?? '';
          const args = arr(ic.args).map((a) => scValDisplay(a));
          base.invocation = { contractId, function: fn, args };
          base.summary = tokenCall(contractId, fn, arr(ic.args), tokens) ?? `Call ${fn} on ${shortAddress(contractId)}`;
        } else if (hk === 'upload_contract_wasm' || hk === 'upload_wasm') {
          base.summary = 'Upload contract code';
        } else {
          base.summary = 'Deploy a contract';
        }
        break;
      }
      case 'account_merge': {
        // The body of account_merge is the destination itself.
        const to = str(b);
        if (to) base.destination = to;
        base.summary = `Close account ${shortAddress(source)} and send all its XLM to ${shortAddress(to ?? '?')}`;
        break;
      }
      case 'set_options': {
        const signer = obj(body.signer);
        const change = {
          masterWeight: typeof body.master_weight === 'number' ? body.master_weight : null,
          signer: str(signer.key) ? { key: str(signer.key) ?? '', weight: Number(signer.weight ?? 0) } : null,
          thresholds:
            body.low_threshold != null || body.med_threshold != null || body.high_threshold != null
              ? { low: num(body.low_threshold), medium: num(body.med_threshold), high: num(body.high_threshold) }
              : null,
        };
        const parts: string[] = [];
        if (change.signer) parts.push(change.signer.weight === 0 ? `remove signer ${shortAddress(change.signer.key)}` : `add signer ${shortAddress(change.signer.key)} (weight ${change.signer.weight})`);
        if (change.masterWeight !== null) parts.push(change.masterWeight === 0 ? 'disable the account\'s own key' : `set the account key's weight to ${change.masterWeight}`);
        if (change.thresholds) parts.push('change signing thresholds');
        if (str(body.home_domain) !== null) parts.push(`set home domain to ${str(body.home_domain)}`);
        if (change.signer || change.masterWeight !== null || change.thresholds) base.controlChange = change;
        base.summary = parts.length ? `Account settings: ${parts.join(', ')}` : 'Change account settings';
        break;
      }
      case 'extend_footprint_ttl':
        base.summary = `Extend contract data lifetime by ${str(body.extend_to) ?? '?'} ledgers`;
        break;
      case 'restore_footprint':
        base.summary = 'Restore archived contract data';
        break;
    }
    return base;
  });
}

/** Plain words for SEP-41 calls on a token Erstt can name: "Send 50 XLM to GBW3…OBIT". */
function tokenCall(contractId: string, fn: string, args: Json[], tokens: TokenDirectory): string | null {
  const known = tokens[contractId];
  const code = known?.code ?? NATIVE_SAC[contractId];
  const decimals = known?.decimals ?? (NATIVE_SAC[contractId] ? 7 : null);
  if (!code || decimals === null) return null;
  const amount = (v: Json | undefined) => {
    const raw = scInt(v);
    return raw === null ? null : formatAmount(raw, decimals);
  };
  const who = (v: Json | undefined) => shortAddress(scAddress(v) ?? '?');
  switch (fn) {
    case 'transfer': {
      const a = amount(args[2]);
      return a === null ? null : `Send ${a} ${code} to ${who(args[1])}`;
    }
    case 'transfer_from': {
      const a = amount(args[3]);
      return a === null ? null : `Move ${a} ${code} from ${who(args[1])} to ${who(args[2])} (using an allowance)`;
    }
    case 'approve': {
      const a = amount(args[2]);
      return a === null ? null : `Allow ${who(args[1])} to spend up to ${a} ${code}`;
    }
    case 'burn': {
      const a = amount(args[1]);
      return a === null ? null : `Burn ${a} ${code}`;
    }
    default:
      return null;
  }
}

const num = (v: Json | undefined): number | null => (typeof v === 'number' ? v : null);

function humanize(type: string): string {
  const s = type.replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/* --------------------------------------------------------------- auth */

export function authorizations(p: ParsedEnvelope): AuthGrant[] {
  const grants: AuthGrant[] = [];
  for (const op of p.operations) {
    const [type, b] = arm(op.body);
    if (type !== 'invoke_host_function') continue;
    for (const entry of arr(obj(b).auth)) grants.push(authGrant(entry, str(op.source_account) ?? p.source));
  }
  return grants;
}

/** One SorobanAuthorizationEntry (JSON) as a grant; `source` signs source-account credentials. */
export function authGrant(entry: Json, source: string): AuthGrant {
  const e = obj(entry);
  const [ck, cb] = arm(e.credentials);
  const creds = obj(cb);
  const root = invocation(e.root_invocation);
  return {
    signer: ck === 'address' ? str(creds.address) ?? '' : source,
    credentials: ck === 'address' ? 'address' : 'source_account',
    expirationLedger: ck === 'address' ? Number(str(creds.signature_expiration_ledger)) || null : null,
    root,
    callCount: count(root),
  };
}

function invocation(v: Json | undefined): InvocationNode {
  const node = obj(v);
  const [fk, fb] = arm(node.function);
  const children = arr(node.sub_invocations).map(invocation);
  if (fk === 'contract_fn') {
    const f = obj(fb);
    return {
      kind: 'contract_call',
      contractId: str(f.contract_address),
      function: str(f.function_name),
      args: arr(f.args).map((a) => scValDisplay(a)),
      children,
    };
  }
  if (fk.startsWith('create_contract')) return { kind: 'create_contract', contractId: null, function: null, args: [], children };
  return { kind: 'other', contractId: null, function: null, args: [], children };
}

const count = (n: InvocationNode): number => 1 + n.children.reduce((s, c) => s + count(c), 0);
