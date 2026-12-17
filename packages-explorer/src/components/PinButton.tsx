// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import React, { useEffect, useState } from 'react';
import { Pin, PinOff } from 'lucide-react';
import type { NetworkId } from '@/lib/networks';
import { addWatch, isWatched, onWatchlistChange, removeWatch } from '@/lib/watchlist';

export default function PinButton({ id, network, label }: { id: string; network: NetworkId; label?: string }) {
  const [pinned, setPinned] = useState(false);

  useEffect(() => {
    const sync = () => setPinned(isWatched(id, network));
    sync();
    return onWatchlistChange(sync);
  }, [id, network]);

  return (
    <button
      type="button"
      onClick={() => (pinned ? removeWatch(id, network) : addWatch(id, network, label))}
      aria-pressed={pinned}
      className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md text-xs border transition-colors ${
        pinned ? 'border-accent text-accent bg-accent-dim' : 'border-line text-fg-secondary hover:text-fg hover:bg-surface'
      }`}
    >
      {pinned ? <PinOff size={13} /> : <Pin size={13} />}
      {pinned ? 'Remove from watchlist' : 'Add to watchlist'}
    </button>
  );
}
