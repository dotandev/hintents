// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import { isNetworkId, type NetworkId } from './networks';

export interface WatchItem {
  id: string;
  network: NetworkId;
  label: string;
  addedAt: number;
}

const KEY = 'erst-explorer-watchlist';
const EVENT = 'erst-watchlist-change';

const CONTRACT = /^C[A-Z2-7]{55}$/;

function valid(x: unknown): x is WatchItem {
  const r = x as WatchItem;
  return !!r && typeof r.id === 'string' && CONTRACT.test(r.id) && isNetworkId(r.network);
}

export function readWatchlist(): WatchItem[] {
  try {
    const raw = window.localStorage.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter(valid).map((r) => ({ ...r, label: typeof r.label === 'string' ? r.label.slice(0, 80) : '', addedAt: Number(r.addedAt) || 0 }))
      : [];
  } catch {
    return [];
  }
}

function write(items: WatchItem[]) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(items));
  } catch {
    // Storage blocked or full: the change only lives until reload.
  }
  window.dispatchEvent(new Event(EVENT));
}

export function isWatched(id: string, network: NetworkId) {
  return readWatchlist().some((w) => w.id === id && w.network === network);
}

export function addWatch(id: string, network: NetworkId, label = '') {
  const items = readWatchlist().filter((w) => !(w.id === id && w.network === network));
  write([...items, { id, network, label, addedAt: Date.now() }]);
}

export function removeWatch(id: string, network: NetworkId) {
  write(readWatchlist().filter((w) => !(w.id === id && w.network === network)));
}

export function setWatchLabel(id: string, network: NetworkId, label: string) {
  write(readWatchlist().map((w) => (w.id === id && w.network === network ? { ...w, label: label.slice(0, 80) } : w)));
}

/** Merges an exported list into the current one. Returns how many were added. */
export function importWatchlist(json: string): number {
  const parsed: unknown = JSON.parse(json);
  const list = Array.isArray(parsed) ? parsed : (parsed as { contracts?: unknown })?.contracts;
  if (!Array.isArray(list)) throw new Error('Expected a JSON array of { id, network, label } objects.');
  const current = readWatchlist();
  const incoming = list.filter(valid);
  const fresh = incoming.filter((i) => !current.some((c) => c.id === i.id && c.network === i.network));
  write([
    ...current,
    ...fresh.map((i) => ({ id: i.id, network: i.network, label: typeof i.label === 'string' ? i.label.slice(0, 80) : '', addedAt: Date.now() })),
  ]);
  return fresh.length;
}

export function exportWatchlist(): string {
  return JSON.stringify({ format: 'erst-explorer-watchlist', version: 1, contracts: readWatchlist() }, null, 2);
}

export function onWatchlistChange(cb: () => void) {
  const handler = () => cb();
  window.addEventListener(EVENT, handler);
  window.addEventListener('storage', handler);
  return () => {
    window.removeEventListener(EVENT, handler);
    window.removeEventListener('storage', handler);
  };
}
