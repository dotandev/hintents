// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import type { ContractInfo, Json, StorageItem } from './soroban';
import { SECONDS_PER_LEDGER } from './soroban';
import { formatScVal } from './format';

/**
 * Highest protocol Erstt's local simulator replays today. Raise this when the
 * simulator upgrade to a newer soroban-env-host lands, so the health check
 * and the transaction page stop warning about newer protocols.
 */
export const ERST_MAX_PROTOCOL = 30;

export type CheckState = 'ok' | 'warn' | 'fail';

export interface HealthCheck {
  id: string;
  label: string;
  state: CheckState;
  value: string;
  reason: string;
}

const WARN_DAYS = 30;
const FAIL_DAYS = 7;

/** Days until a ledger, as an estimate from the ~5 s ledger close time. */
export function daysUntil(liveUntil: number, latest: number) {
  return ((liveUntil - latest) * SECONDS_PER_LEDGER) / 86400;
}

function ttlCheck(id: string, label: string, liveUntil: number | null, latest: number, what: string): HealthCheck {
  if (liveUntil === null) {
    return { id, label, state: 'warn', value: 'unknown', reason: 'RPC did not report a live-until ledger for this entry.' };
  }
  if (liveUntil < latest) {
    return {
      id,
      label,
      state: 'fail',
      value: `archived at ledger ${liveUntil.toLocaleString('en-US')}`,
      reason: `Calls fail until the ${what} is restored (stellar contract restore, or a RestoreFootprint operation).`,
    };
  }
  const days = daysUntil(liveUntil, latest);
  const value = `~${days < 1 ? '<1' : Math.round(days)} days (ledger ${liveUntil.toLocaleString('en-US')})`;
  if (days < FAIL_DAYS) {
    return { id, label, state: 'fail', value, reason: `Archives within a week. Extend it now: stellar contract extend.` };
  }
  if (days < WARN_DAYS) {
    return { id, label, state: 'warn', value, reason: `Archives within ${WARN_DAYS} days. Plan an extension with stellar contract extend.` };
  }
  return { id, label, state: 'ok', value, reason: 'Estimate at ~5 s per ledger. Extend before it reaches 30 days.' };
}

const UPGRADE_FN = /^(upgrade|upgrade_contract|upgrade_wasm|update_code|update_wasm|set_wasm|set_code|set_contract_code)$/;
const ADMIN_KEY = /admin|owner|governance|authority|operator|manager/i;

/**
 * Instance storage entries that look like an admin or owner role: top-level
 * keys such as Admin, and address fields such as global_admin inside a
 * config struct.
 */
export function adminEntries(storage: StorageItem[]) {
  const out: { key: string; val: string }[] = [];
  const walk = (path: string, v: Json, depth: number) => {
    if (depth > 4 || !v || typeof v !== 'object' || Array.isArray(v)) return;
    const o = v as { [k: string]: Json };
    if (Array.isArray(o.map)) {
      for (const e of o.map as Json[]) {
        const entry = e as { key?: Json; val?: Json };
        const k = formatScVal(entry.key ?? null);
        const val = entry.val as { [k: string]: Json } | undefined;
        if (ADMIN_KEY.test(k) && val && typeof val.address === 'string') out.push({ key: `${path}.${k}`, val: val.address });
        else walk(`${path}.${k}`, entry.val ?? null, depth + 1);
      }
    } else if (Array.isArray(o.vec)) {
      (o.vec as Json[]).forEach((x) => walk(path, x, depth + 1));
    }
  };
  for (const s of storage) {
    const key = formatScVal(s.key);
    const val = formatScVal(s.val);
    if (ADMIN_KEY.test(key) && val.length < 120) out.push({ key, val });
    else walk(key, s.val, 0);
  }
  return out.slice(0, 4);
}

function sdkMajor(sdk: string | undefined) {
  const m = sdk?.match(/^(\d+)\./);
  return m ? Number(m[1]) : null;
}

export function computeHealth(info: ContractInfo): HealthCheck[] {
  const checks: HealthCheck[] = [];
  const ex = info.executable;

  checks.push(ttlCheck('instance-ttl', 'Instance archive', info.instance.liveUntilLedger, info.latestLedger, 'instance'));
  if (ex.kind === 'wasm') {
    if (ex.code) {
      checks.push(ttlCheck('code-ttl', 'Code archive', ex.code.liveUntilLedger, info.latestLedger, 'WASM code entry'));
    } else {
      checks.push({
        id: 'code-ttl',
        label: 'Code archive',
        state: 'fail',
        value: 'not returned by RPC',
        reason: 'The WASM code entry is missing, most likely archived and evicted. Restore it before calling the contract.',
      });
    }
  }

  // Protocol compatibility
  const net = info.networkProtocol;
  if (ex.kind === 'wasm' && ex.protocol) {
    const p = ex.protocol.protocol;
    if (net !== null && p > net) {
      checks.push({
        id: 'protocol',
        label: 'Protocol',
        state: 'fail',
        value: `built for ${p}, network runs ${net}`,
        reason: 'The contract targets a newer protocol than the network supports, so it cannot run here.',
      });
    } else {
      checks.push({
        id: 'protocol',
        label: 'Protocol',
        state: 'ok',
        value: `built for ${p}${net !== null ? `, network runs ${net}` : ''}`,
        reason: 'Contracts built for an older protocol keep running on newer ones.',
      });
    }
  } else if (ex.kind === 'wasm') {
    checks.push({
      id: 'protocol',
      label: 'Protocol',
      state: 'warn',
      value: 'not declared',
      reason: 'The WASM has no contractenvmetav0 section, so its target protocol is unknown.',
    });
  }

  const replayTarget = Math.max(net ?? 0, ex.kind === 'wasm' && ex.protocol ? ex.protocol.protocol : 0);
  checks.push(
    replayTarget > ERST_MAX_PROTOCOL
      ? {
          id: 'erst',
          label: 'Erstt replay',
          state: 'warn',
          value: `supports up to ${ERST_MAX_PROTOCOL}`,
          reason: `Transactions here run under protocol ${replayTarget}. Erstt replays them with the protocol ${ERST_MAX_PROTOCOL} host, so results can differ where the protocols differ. Support rises when the simulator upgrade lands.`,
        }
      : {
          id: 'erst',
          label: 'Erstt replay',
          state: 'ok',
          value: `supports up to ${ERST_MAX_PROTOCOL}`,
          reason: 'Erstt can replay this contract’s transactions locally.',
        },
  );

  // Upgradeability
  const admins = adminEntries(info.instance.storage);
  const adminText = admins.map((a) => `${a.key} = ${a.val}`).join('; ');
  if (ex.kind === 'stellar-asset') {
    checks.push({
      id: 'upgrade',
      label: 'Upgradeable',
      state: 'ok',
      value: 'no (built in)',
      reason: admins.length ? `Asset admin: ${adminText}. The admin can mint, clawback and set authorization.` : 'Asset contracts cannot be upgraded.',
    });
  } else if (ex.spec) {
    const fn = ex.spec.functions.find((f) => UPGRADE_FN.test(f.name));
    if (!fn) {
      checks.push({
        id: 'upgrade',
        label: 'Upgradeable',
        state: 'ok',
        value: 'no upgrade function',
        reason: 'The spec exports no upgrade-style function, so the code is fixed unless it upgrades through another entry point.',
      });
    } else {
      checks.push({
        id: 'upgrade',
        label: 'Upgradeable',
        state: admins.length ? 'ok' : 'warn',
        value: `yes, via ${fn.name}()`,
        reason: admins.length
          ? `Controlled by ${adminText}. Diff each new version for breaking changes before it ships.`
          : 'No admin-like key in instance storage, so who may upgrade is not visible here. Check the function’s auth before relying on the code staying the same.',
      });
    }
  }

  // Toolchain
  if (ex.kind === 'wasm') {
    const sdk = ex.meta.find((m) => m.key === 'rssdkver')?.val;
    const rust = ex.meta.find((m) => m.key === 'rsver')?.val;
    const major = sdkMajor(sdk);
    if (!sdk) {
      checks.push({ id: 'sdk', label: 'Toolchain', state: 'warn', value: 'not recorded', reason: 'No rssdkver in contractmetav0; the build cannot be reproduced from metadata.' });
    } else if (major !== null && net !== null && net - major >= 3) {
      checks.push({
        id: 'sdk',
        label: 'Toolchain',
        state: 'warn',
        value: `soroban-sdk ${sdk.split('#')[0]}${rust ? `, Rust ${rust}` : ''}`,
        reason: `soroban-sdk majors track protocol versions; this build is ${net - major} behind the network. Rebuild with a current SDK before the next upgrade.`,
      });
    } else {
      checks.push({
        id: 'sdk',
        label: 'Toolchain',
        state: 'ok',
        value: `soroban-sdk ${sdk.split('#')[0]}${rust ? `, Rust ${rust}` : ''}`,
        reason: 'Recorded in contractmetav0, which a reproducible build can match.',
      });
    }
  }

  return checks;
}

export function worstState(checks: HealthCheck[]): CheckState {
  if (checks.some((c) => c.state === 'fail')) return 'fail';
  if (checks.some((c) => c.state === 'warn')) return 'warn';
  return 'ok';
}
