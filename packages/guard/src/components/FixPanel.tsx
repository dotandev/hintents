// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

'use client';

import type { FixProposal } from '@erst/client';
import type { TransactionAnalysis } from '@erst/core';
import { Networks } from '@stellar/stellar-sdk';
import { useState } from 'react';
import { client, type Network } from '@/lib/erst';
import styles from './FixPanel.module.css';

const PASSPHRASE: Record<Network, string> = { mainnet: Networks.PUBLIC, testnet: Networks.TESTNET };

/** SEP-7: hand an unsigned transaction to the user's wallet to review and sign. */
const sep7 = (xdr: string, network: Network) =>
  `web+stellar:tx?xdr=${encodeURIComponent(xdr)}${network === 'testnet' ? `&network_passphrase=${encodeURIComponent(PASSPHRASE.testnet)}` : ''}`;

export default function FixPanel({ network, envelopeXdr, analysis }: { network: Network; envelopeXdr: string; analysis: TransactionAnalysis }) {
  const [state, setState] = useState<{ kind: 'idle' } | { kind: 'loading' } | { kind: 'done'; fix: FixProposal } | { kind: 'error'; message: string }>({ kind: 'idle' });
  const [copied, setCopied] = useState<number | null>(null);

  if (analysis.outcome.kind !== 'failure') return null;

  const run = async () => {
    setState({ kind: 'loading' });
    try {
      setState({ kind: 'done', fix: await client(network).fixTransaction(envelopeXdr, analysis) });
    } catch (e) {
      setState({ kind: 'error', message: (e as Error).message });
    }
  };

  return (
    <section className={styles.panel} aria-live="polite">
      {state.kind === 'idle' && (
        <div className={styles.row}>
          <div>
            <h3 className={styles.title}>Fix it</h3>
            <p className={styles.muted}>Erst can build a corrected transaction for you to sign in your own wallet, when one exists.</p>
          </div>
          <button type="button" className={styles.primary} onClick={run}>
            Find a fix
          </button>
        </div>
      )}
      {state.kind === 'loading' && <p className={styles.muted}>Building and checking a fix against the live network…</p>}
      {state.kind === 'error' && <p className={styles.error}>Could not build a fix: {state.message}</p>}
      {state.kind === 'done' && !state.fix.fixable && (
        <>
          <h3 className={styles.title}>No transaction can fix this one</h3>
          <p>{state.fix.reason}</p>
        </>
      )}
      {state.kind === 'done' && state.fix.fixable && (
        <>
          <h3 className={styles.title}>{state.fix.title}</h3>
          <p>{state.fix.description}</p>
          <p className={state.fix.verified ? styles.ok : styles.muted}>
            {state.fix.verified ? 'Checked: this fix simulates successfully against the live network.' : 'Built, but not simulated.'}
          </p>
          {state.fix.notes.length > 0 && (
            <ul className={styles.notes}>
              {state.fix.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
          <ol className={styles.steps}>
            {state.fix.steps.map((step, i) => (
              <li key={i}>
                <p className={styles.stepTitle}>{step.purpose}</p>
                <div className={styles.actions}>
                  <a className={styles.primary} href={sep7(step.xdr, network)}>
                    Open in wallet
                  </a>
                  <button
                    type="button"
                    className={styles.ghost}
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(step.xdr);
                        setCopied(i);
                        setTimeout(() => setCopied(null), 1500);
                      } catch {
                        setCopied(null);
                      }
                    }}
                  >
                    {copied === i ? 'Copied' : 'Copy transaction (XDR)'}
                  </button>
                </div>
              </li>
            ))}
          </ol>
          <p className={styles.muted}>Unsigned. Your wallet shows the transaction and asks you to approve it; Erst never sees your keys.</p>
        </>
      )}
    </section>
  );
}
