// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { NETWORKS, networkLabel, parseInput, recentFailure, type Network } from '@/lib/erst';
import styles from './LookupForm.module.css';

export const ENVELOPE_KEY = 'erst-guard-envelope';

/** Paste a hash or an envelope; routes to the explanation or the pre-sign check. */
export default function LookupForm({ initialNetwork = 'mainnet', autoFocus = false }: { initialNetwork?: Network; autoFocus?: boolean }) {
  const router = useRouter();
  const [network, setNetwork] = useState<Network>(initialNetwork);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const go = (raw: string, net: Network) => {
    const input = parseInput(raw);
    if (input.kind === 'invalid') {
      setError(input.reason);
      return;
    }
    setError(null);
    if (input.kind === 'hash') {
      router.push(`/tx/?network=${net}&hash=${input.hash}`);
    } else {
      try {
        sessionStorage.setItem(ENVELOPE_KEY, input.xdr);
      } catch {
        // Storage can be unavailable (private mode); the URL carries it instead.
      }
      router.push(`/check/?network=${net}${input.xdr.length < 6000 ? `&xdr=${encodeURIComponent(input.xdr)}` : ''}`);
    }
  };

  const example = async (kind: 'contract' | 'payment') => {
    setBusy(kind);
    setError(null);
    try {
      const hash = await recentFailure(network, kind);
      if (!hash) setError(`No failed ${kind === 'contract' ? 'contract call' : 'payment'} in the last few ledgers. Try again in a moment.`);
      else go(hash, network);
    } catch {
      setError(`Could not reach ${networkLabel(network)} RPC. Check your connection and try again.`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        go(value, network);
      }}
    >
      <div className={styles.row}>
        <div className={styles.networks} role="radiogroup" aria-label="Network">
          {NETWORKS.map((n) => (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={network === n}
              className={styles.network}
              onClick={() => setNetwork(n)}
            >
              {networkLabel(n)}
            </button>
          ))}
        </div>
      </div>
      <label className={styles.label} htmlFor="lookup">
        Transaction hash, or a transaction to check before signing
      </label>
      <div className={styles.inputRow}>
        <textarea
          id="lookup"
          className={styles.input}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              go(value, network);
            }
          }}
          placeholder="e.g. d6457090…cfac7, or AAAAAgAAAAA… (XDR)"
          rows={2}
          spellCheck={false}
          autoFocus={autoFocus}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'lookup-error' : undefined}
        />
        <button type="submit" className={styles.submit}>
          Explain
        </button>
      </div>
      {error && (
        <p id="lookup-error" className={styles.error} role="alert">
          {error}
        </p>
      )}
      <div className={styles.examples}>
        <span>Or explain a real failure from the last minute:</span>
        <button type="button" className={styles.chip} onClick={() => example('contract')} disabled={busy !== null}>
          {busy === 'contract' ? 'Finding one…' : 'A failed contract call'}
        </button>
        <button type="button" className={styles.chip} onClick={() => example('payment')} disabled={busy !== null}>
          {busy === 'payment' ? 'Finding one…' : 'A failed payment or trade'}
        </button>
      </div>
    </form>
  );
}
