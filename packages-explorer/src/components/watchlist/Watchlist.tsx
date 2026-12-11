// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Download, Upload, X } from 'lucide-react';
import { NETWORKS } from '@/lib/networks';
import { lookupContract, type ContractInfo } from '@/lib/soroban';
import { computeHealth, daysUntil, worstState, type CheckState } from '@/lib/health';
import { sacAssetLabel, shorten } from '@/lib/format';
import {
  exportWatchlist,
  importWatchlist,
  onWatchlistChange,
  readWatchlist,
  removeWatch,
  setWatchLabel,
  type WatchItem,
} from '@/lib/watchlist';

const TONE: Record<CheckState, string> = { ok: 'text-ok', warn: 'text-warn', fail: 'text-err' };

export function useWatchlist() {
  const [items, setItems] = useState<WatchItem[] | null>(null);
  useEffect(() => {
    const sync = () => setItems(readWatchlist());
    sync();
    return onWatchlistChange(sync);
  }, []);
  return items;
}

type RowState = { status: 'loading' } | { status: 'ready'; info: ContractInfo } | { status: 'error'; message: string };

function Countdown({ liveUntil, latest }: { liveUntil: number | null; latest: number }) {
  if (liveUntil === null) return <span className="text-fg-muted">unknown</span>;
  if (liveUntil < latest) return <span className="text-err">archived</span>;
  const d = daysUntil(liveUntil, latest);
  const tone = d < 7 ? 'text-err' : d < 30 ? 'text-warn' : 'text-fg';
  return <span className={tone}>~{d < 1 ? '<1' : Math.round(d)} d</span>;
}

export function WatchRow({ item, editable }: { item: WatchItem; editable: boolean }) {
  const [state, setState] = useState<RowState>({ status: 'loading' });
  const [label, setLabel] = useState(item.label);

  useEffect(() => {
    let cancelled = false;
    lookupContract(item.network, item.id)
      .then((info) => !cancelled && setState({ status: 'ready', info }))
      .catch((e: unknown) => !cancelled && setState({ status: 'error', message: e instanceof Error ? e.message : String(e) }));
    return () => {
      cancelled = true;
    };
  }, [item.id, item.network]);

  useEffect(() => setLabel(item.label), [item.label]);

  const info = state.status === 'ready' ? state.info : null;
  // The Erstt replay check depends on the network, not the contract, so it is
  // left out of per-row status to keep rows comparable.
  const checks = info ? computeHealth(info).filter((c) => c.id !== 'erst') : [];
  const worst = info ? worstState(checks) : null;
  const issues = checks.filter((c) => c.state !== 'ok');
  const fallbackName = info?.executable.kind === 'stellar-asset' ? sacAssetLabel(info.instance.storage) : null;

  return (
    <li className="px-4 py-3 min-w-0">
      <div className="flex flex-col sm:flex-row sm:items-start gap-2 sm:gap-4">
        <div className="min-w-0 flex-1">
          {editable ? (
            <input
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              onBlur={() => label !== item.label && setWatchLabel(item.id, item.network, label)}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
              placeholder={fallbackName ?? 'Add a label'}
              aria-label={`Label for ${item.id}`}
              maxLength={80}
              className="w-full max-w-xs bg-transparent text-base sm:text-sm text-fg placeholder:text-fg-muted outline-none border-b border-transparent hover:border-line focus:border-accent"
            />
          ) : (
            <p className="text-sm text-fg truncate">{item.label || fallbackName || 'Unlabelled contract'}</p>
          )}
          <Link href={`/contract/${encodeURIComponent(item.network)}/${encodeURIComponent(item.id)}`} className="block font-mono text-[12px] text-fg-secondary hover:text-fg truncate">
            <span className="text-fg-muted">{item.network} · </span>
            <span className="sm:hidden">{shorten(item.id, 8)}</span>
            <span className="hidden sm:inline">{item.id}</span>
          </Link>
        </div>
        <div className="flex items-center gap-4 font-mono text-[12px] shrink-0">
          {state.status === 'loading' && <span className="skeleton h-3 w-40" aria-label="Checking" />}
          {state.status === 'error' && <span className="text-err max-w-[16rem] truncate" title={state.message}>{state.message}</span>}
          {info && (
            <>
              <span title="Instance archive countdown (estimate)">
                <span className="text-fg-muted">inst </span>
                <Countdown liveUntil={info.instance.liveUntilLedger} latest={info.latestLedger} />
              </span>
              {info.executable.kind === 'wasm' && (
                <span title="Code archive countdown (estimate)">
                  <span className="text-fg-muted">code </span>
                  <Countdown liveUntil={info.executable.code?.liveUntilLedger ?? null} latest={info.latestLedger} />
                </span>
              )}
              {worst && (
                <span className={`inline-flex items-center gap-1.5 ${TONE[worst]}`}>
                  <span className="status-dot" aria-hidden="true" />
                  {worst === 'ok' ? 'healthy' : `${issues.length} to check`}
                </span>
              )}
            </>
          )}
          {editable && (
            <button
              type="button"
              onClick={() => removeWatch(item.id, item.network)}
              className="flex items-center justify-center w-7 h-7 rounded-md text-fg-muted hover:text-fg hover:bg-surface"
              aria-label={`Remove ${item.label || item.id} from watchlist`}
            >
              <X size={14} />
            </button>
          )}
        </div>
      </div>
      {issues.length > 0 && (
        <ul className="mt-2 flex flex-col gap-0.5 text-xs">
          {issues.map((c) => (
            <li key={c.id} className="flex items-start gap-1.5 min-w-0">
              <span className={`mt-[5px] status-dot ${TONE[c.state]}`} aria-hidden="true" />
              <span className="text-fg-secondary break-words">
                {c.label}: <span className="font-mono">{c.value}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

export default function WatchlistPage() {
  const items = useWatchlist();
  const fileRef = useRef<HTMLInputElement>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  const doExport = () => {
    const url = URL.createObjectURL(new Blob([exportWatchlist()], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'erst-watchlist.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const doImport = async (file: File) => {
    try {
      const added = importWatchlist(await file.text());
      setNotice({ tone: 'ok', text: added ? `Imported ${added} contract${added === 1 ? '' : 's'}.` : 'Nothing new to import: every contract is already on the list.' });
    } catch (e) {
      setNotice({ tone: 'err', text: `Could not import that file. ${e instanceof Error ? e.message : ''}` });
    }
  };

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-10 sm:py-14">
      <p className="font-mono text-xs text-fg-muted mb-3">watchlist</p>
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-8">
        <div>
          <h1 className="text-2xl sm:text-4xl font-semibold tracking-tight mb-3">Contracts you depend on</h1>
          <p className="text-fg-secondary max-w-2xl">
            Archive countdowns and health checks for pinned contracts, read fresh from RPC each time this page opens. The list
            lives in this browser; export it to move it.
          </p>
        </div>
        <div className="flex gap-2 shrink-0">
          <button
            type="button"
            onClick={doExport}
            disabled={!items?.length}
            className="inline-flex items-center gap-2 h-9 px-3 rounded-md border border-line-strong bg-surface text-sm text-fg hover:bg-surface-hover disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Download size={14} /> Export JSON
          </button>
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="inline-flex items-center gap-2 h-9 px-3 rounded-md border border-line-strong bg-surface text-sm text-fg hover:bg-surface-hover"
          >
            <Upload size={14} /> Import JSON
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) doImport(f);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      {notice && (
        <p role="status" className={`mb-4 text-sm ${notice.tone === 'ok' ? 'text-ok' : 'text-err'}`}>
          {notice.text}
        </p>
      )}

      {items === null ? (
        <div className="skeleton h-24" />
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-line-strong px-6 py-12 text-center">
          <p className="text-fg mb-2">No contracts pinned yet</p>
          <p className="text-sm text-fg-secondary mb-6">Open a contract and choose Add to watchlist to track its archive dates and health here.</p>
          <Link href="/" className="inline-flex items-center h-10 px-4 rounded-lg bg-accent text-accent-fg text-sm font-semibold hover:brightness-110">
            Look up a contract
          </Link>
        </div>
      ) : (
        <section className="rounded-xl border border-line bg-bg-elevated overflow-hidden">
          <header className="flex items-center justify-between h-9 px-4 border-b border-line bg-surface font-mono text-[11px] text-fg-secondary">
            <h2>
              {items.length} pinned
            </h2>
            <span className="hidden sm:inline text-fg-muted">days are estimates at ~5 s per ledger</span>
          </header>
          <ul className="divide-y divide-line">
            {items.map((it) => (
              <WatchRow key={`${it.network}-${it.id}`} item={it} editable />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** Compact home-page section; renders nothing when the list is empty. */
export function WatchlistSummary() {
  const items = useWatchlist();
  if (!items || items.length === 0) return null;
  return (
    <section aria-labelledby="watch-heading" className="rounded-xl border border-line bg-bg-elevated overflow-hidden">
      <header className="flex items-center justify-between gap-3 h-9 px-4 border-b border-line bg-surface font-mono text-[11px] text-fg-secondary">
        <h2 id="watch-heading" className="font-medium">
          Watchlist
        </h2>
        <Link href="/watchlist" className="text-fg-muted hover:text-fg">
          Manage watchlist
        </Link>
      </header>
      <ul className="divide-y divide-line">
        {items.slice(0, 5).map((it) => (
          <WatchRow key={`${it.network}-${it.id}`} item={it} editable={false} />
        ))}
      </ul>
    </section>
  );
}
