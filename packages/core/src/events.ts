// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// Turns contract events into asset movements. Token events follow SEP-41 and,
// since protocol 23, the unified asset events of CAP-67, which also cover
// classic payments and the transaction fee.

import type { Approval, AssetDelta } from './analysis.js';
import { tokenAsset, type TokenDirectory } from './assets.js';
import { arm, arr, formatAmount, obj, scAddress, scInt, scString, scSymbol, str, type Json } from './xdr.js';

export interface NormalizedEvent {
  contractId: string | null;
  type: 'contract' | 'system' | 'diagnostic' | string;
  topics: Json[];
  data: Json;
  /** False for events from a call that later failed (diagnostic events only). */
  successful: boolean;
  /** For transaction-level events: before_all_txs, after_tx, after_all_txs. */
  stage?: string;
}

/** Accepts a ContractEvent, a DiagnosticEvent or a TransactionEvent in JSON form. */
export function normalizeEvent(v: Json): NormalizedEvent {
  const o = obj(v);
  if ('in_successful_contract_call' in o) {
    return { ...normalizeEvent(o.event ?? null), successful: o.in_successful_contract_call === true };
  }
  if ('stage' in o) {
    return { ...normalizeEvent(o.event ?? null), stage: str(o.stage) ?? undefined };
  }
  const body = obj(obj(o.body).v0);
  return {
    contractId: str(o.contract_id),
    type: str(o.type) ?? 'contract',
    topics: arr(body.topics),
    data: body.data ?? null,
    successful: true,
  };
}

/* ------------------------------------------------------------ effects */

export interface EffectsResult {
  effects: AssetDelta[];
  approvals: Approval[];
  /** Net XLM fee per account from `fee` events (positive: paid). */
  feeEvents: Map<string, bigint>;
  unrecognized: number;
}

const TOKEN_TOPICS = new Set(['transfer', 'mint', 'burn', 'clawback', 'approve', 'fee', 'set_authorized', 'set_admin']);

export function computeEffects(events: NormalizedEvent[], directory: TokenDirectory): EffectsResult {
  // SAC events carry their asset name in the last topic; remember it per contract.
  const sacNames = new Map<string, string>();
  for (const e of events) {
    const last = e.topics[e.topics.length - 1];
    const name = scString(last);
    if (e.contractId && name && (name === 'native' || /^[A-Za-z0-9]{1,12}:G[A-Z2-7]{55}$/.test(name))) sacNames.set(e.contractId, name);
  }

  const deltas = new Map<string, { account: string; contractId: string; amount: bigint }>();
  const add = (account: string | null, contractId: string, amount: bigint) => {
    if (!account || amount === 0n) return;
    const key = `${account}|${contractId}`;
    const cur = deltas.get(key) ?? { account, contractId, amount: 0n };
    cur.amount += amount;
    deltas.set(key, cur);
  };

  const approvals: Approval[] = [];
  const feeEvents = new Map<string, bigint>();
  let unrecognized = 0;

  for (const e of events) {
    if (e.type !== 'contract' || !e.successful || !e.contractId) continue;
    const name = scSymbol(e.topics[0]);
    if (!name || !TOKEN_TOPICS.has(name)) {
      unrecognized++;
      continue;
    }
    const addrs = e.topics.slice(1).map(scAddress).filter((a): a is string => a !== null);
    const amount = eventAmount(e.data);
    switch (name) {
      case 'transfer':
        if (amount === null || addrs.length < 2) { unrecognized++; break; }
        add(addrs[0] ?? null, e.contractId, -amount);
        add(addrs[1] ?? null, e.contractId, amount);
        break;
      case 'mint':
        // SEP-41 before CAP-67: [mint, admin, to]; CAP-67: [mint, to].
        if (amount === null || addrs.length < 1) { unrecognized++; break; }
        add(addrs[addrs.length - 1] ?? null, e.contractId, amount);
        break;
      case 'burn':
        if (amount === null || addrs.length < 1) { unrecognized++; break; }
        add(addrs[0] ?? null, e.contractId, -amount);
        break;
      case 'clawback':
        // [clawback, admin, from] or [clawback, from].
        if (amount === null || addrs.length < 1) { unrecognized++; break; }
        add(addrs[addrs.length - 1] ?? null, e.contractId, -amount);
        break;
      case 'fee':
        if (amount === null || !addrs[0]) break;
        feeEvents.set(addrs[0], (feeEvents.get(addrs[0]) ?? 0n) + amount);
        break;
      case 'approve': {
        const items = arr(obj(e.data).vec);
        const raw = scInt(items[0]) ?? scInt(e.data);
        if (raw === null || addrs.length < 2) { unrecognized++; break; }
        const asset = tokenAsset(e.contractId, sacNames.get(e.contractId) ?? null, directory);
        const until = scInt(items[1]);
        approvals.push({
          owner: addrs[0] ?? '',
          spender: addrs[1] ?? '',
          asset,
          amount: raw,
          display: asset.decimals !== null ? formatAmount(raw, asset.decimals) : null,
          liveUntilLedger: until !== null ? Number(until) : null,
        });
        break;
      }
      default:
        // set_authorized, set_admin: administrative, no balance change.
        break;
    }
  }

  const effects: AssetDelta[] = [];
  for (const d of deltas.values()) {
    if (d.amount === 0n) continue;
    const asset = tokenAsset(d.contractId, sacNames.get(d.contractId) ?? null, directory);
    const amount = d.amount.toString();
    effects.push({ account: d.account, asset, amount, display: asset.decimals !== null ? formatAmount(amount, asset.decimals) : null });
  }
  effects.sort((a, b) => a.account.localeCompare(b.account) || a.asset.code.localeCompare(b.asset.code));
  return { effects, approvals, feeEvents, unrecognized };
}

/** Token amounts are an i128, or (CAP-67, muxed destinations) a map with an `amount` entry. */
function eventAmount(data: Json): bigint | null {
  const direct = scInt(data);
  if (direct !== null) return BigInt(direct);
  const [k, b] = arm(data);
  if (k === 'map') {
    for (const entry of arr(b)) {
      const e = obj(entry);
      if (scSymbol(e.key) === 'amount') {
        const v = scInt(e.val);
        return v === null ? null : BigInt(v);
      }
    }
  }
  return null;
}
