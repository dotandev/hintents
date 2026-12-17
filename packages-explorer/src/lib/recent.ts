// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import { isNetworkId, type NetworkId } from './networks';

export interface RecentLookup {
  id: string;
  network: NetworkId;
  /** Short description captured at lookup time, e.g. "WASM · 43 functions". */
  summary: string;
  at: number;
}

const KEY = 'erst-explorer-recent';
const MAX = 8;

export function readRecent(): RecentLookup[] {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (r): r is RecentLookup =>
        !!r && typeof r.id === 'string' && isNetworkId(r.network) && typeof r.summary === 'string' && typeof r.at === 'number',
    );
  } catch {
    return [];
  }
}

export function pushRecent(entry: Omit<RecentLookup, 'at'>) {
  try {
    const next = [
      { ...entry, at: Date.now() },
      ...readRecent().filter((r) => !(r.id === entry.id && r.network === entry.network)),
    ].slice(0, MAX);
    window.localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Storage blocked or full: recent lookups are a convenience only.
  }
}

export function clearRecent() {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    // ignore
  }
}
