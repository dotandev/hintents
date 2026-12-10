// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import React, { useEffect, useId, useState } from 'react';
import { NETWORKS, NETWORK_IDS, getRpcUrl, setRpcUrl, type NetworkId } from '@/lib/networks';

/**
 * Per-network Soroban RPC endpoint, kept in this browser only. Lets people
 * use their own node or a keyed provider when the public default is down or
 * rate limited.
 */
export default function RpcSettings({
  only,
  onSaved,
}: {
  /** Show a single network's field (used inside error states). */
  only?: NetworkId;
  onSaved?: () => void;
}) {
  const networks = only ? [only] : NETWORK_IDS;
  return (
    <div className="flex flex-col gap-4">
      {networks.map((n) => (
        <RpcField key={n} network={n} onSaved={onSaved} />
      ))}
      <p className="text-xs text-fg-muted leading-relaxed">
        Saved in this browser only. The endpoint must accept browser requests (CORS) and serve Soroban JSON-RPC.
      </p>
    </div>
  );
}

function RpcField({ network, onSaved }: { network: NetworkId; onSaved?: () => void }) {
  const id = useId();
  const [value, setValue] = useState('');
  const [saved, setSaved] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const current = getRpcUrl(network);
    setValue(current);
    setSaved(current);
  }, [network]);

  const isDefault = saved === NETWORKS[network].defaultRpcUrl;

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    const next = value.trim();
    try {
      const u = new URL(next);
      if (u.protocol !== 'https:' && u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') {
        setError('Use an https:// URL (http is allowed for localhost only).');
        return;
      }
    } catch {
      setError('That is not a valid URL.');
      return;
    }
    setError(null);
    setRpcUrl(network, next);
    setSaved(next);
    setNotice('Saved.');
    onSaved?.();
  };

  const reset = () => {
    setRpcUrl(network, null);
    const def = NETWORKS[network].defaultRpcUrl;
    setValue(def);
    setSaved(def);
    setError(null);
    setNotice('Reset to the public default.');
    onSaved?.();
  };

  return (
    <form onSubmit={save} className="flex flex-col gap-1.5">
      <label htmlFor={id} className="flex items-center justify-between gap-2 text-xs text-fg-secondary">
        <span>{NETWORKS[network].label} RPC endpoint</span>
        <span className="font-mono text-fg-muted">{isDefault ? 'public default' : 'custom'}</span>
      </label>
      <div className="flex flex-col sm:flex-row gap-2">
        <input
          id={id}
          type="url"
          value={value}
          spellCheck={false}
          onChange={(e) => {
            setValue(e.target.value);
            setNotice(null);
          }}
          className="min-w-0 flex-1 h-9 rounded-md border border-line-strong bg-bg px-2.5 font-mono text-base sm:text-[13px] text-fg outline-none focus:border-accent"
          aria-invalid={!!error}
        />
        <div className="flex gap-2">
          <button
            type="submit"
            disabled={value.trim() === saved}
            className="h-9 px-3 rounded-md bg-surface border border-line-strong text-sm text-fg hover:bg-surface-hover disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Save endpoint
          </button>
          {!isDefault && (
            <button
              type="button"
              onClick={reset}
              className="h-9 px-3 rounded-md text-sm text-fg-secondary hover:text-fg"
            >
              Use default
            </button>
          )}
        </div>
      </div>
      {error && <p className="text-xs text-err">{error}</p>}
      {notice && !error && (
        <p className="text-xs text-ok" role="status">
          {notice}
        </p>
      )}
    </form>
  );
}
