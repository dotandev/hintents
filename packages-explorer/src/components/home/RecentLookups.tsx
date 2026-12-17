// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { clearRecent, readRecent, type RecentLookup } from '@/lib/recent';

function ago(ts: number) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

/** Lookups made in this browser. Renders nothing until storage has been read. */
export default function RecentLookups() {
  const [items, setItems] = useState<RecentLookup[]>([]);

  useEffect(() => {
    setItems(readRecent());
  }, []);

  if (items.length === 0) return null;

  return (
    <section aria-labelledby="recent-heading" className="rounded-xl border border-line bg-bg-elevated overflow-hidden">
      <header className="flex items-center justify-between gap-3 h-9 px-4 border-b border-line bg-surface font-mono text-[11px] text-fg-secondary">
        <h2 id="recent-heading" className="font-medium">
          Recent lookups
        </h2>
        <button
          type="button"
          onClick={() => {
            clearRecent();
            setItems([]);
          }}
          className="text-fg-muted hover:text-fg"
        >
          Clear history
        </button>
      </header>
      <ul className="divide-y divide-line">
        {items.map((r) => (
          <li key={`${r.network}-${r.id}`}>
            <Link
              href={`/${/^[0-9a-f]{64}$/.test(r.id) ? 'tx' : 'contract'}/${r.network}/${r.id}`}
              className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-4 px-4 py-2.5 hover:bg-surface transition-colors min-w-0"
            >
              <span className="font-mono text-[12px] text-fg truncate min-w-0 sm:flex-1">{r.id}</span>
              <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-fg-muted">
                <span className="font-mono">{r.network}</span>
                <span>{r.summary}</span>
                <span>{ago(r.at)}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
