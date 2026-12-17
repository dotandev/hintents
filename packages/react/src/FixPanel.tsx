// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import type { ErstClient, FixProposal } from '@erstt/client';
import type { TransactionAnalysis } from '@erstt/core';
import { Networks } from '@stellar/stellar-sdk';
import { useState } from 'react';

const PASSPHRASE: Record<string, string> = { mainnet: Networks.PUBLIC, testnet: Networks.TESTNET, futurenet: Networks.FUTURENET };

/** A SEP-7 link: hands an unsigned transaction to the user's wallet to review and sign. */
export function sep7Link(xdr: string, network: string): string {
  const passphrase = network === 'mainnet' ? '' : PASSPHRASE[network] ?? '';
  return `web+stellar:tx?xdr=${encodeURIComponent(xdr)}${passphrase ? `&network_passphrase=${encodeURIComponent(passphrase)}` : ''}`;
}

export interface FixPanelProps {
  client: ErstClient;
  envelopeXdr: string;
  analysis: TransactionAnalysis;
  /**
   * Sign and submit a fix step in your wallet. Without it, each step offers a
   * SEP-7 link and a copy button.
   */
  onSign?: (xdr: string, step: { purpose: string; index: number }) => void | Promise<void>;
}

/** "Fix it": builds the corrected transaction(s) for a failure, or says who has to act. */
export function FixPanel({ client, envelopeXdr, analysis, onSign }: FixPanelProps) {
  const [state, setState] = useState<{ kind: 'idle' } | { kind: 'loading' } | { kind: 'done'; fix: FixProposal } | { kind: 'error'; message: string }>({ kind: 'idle' });
  const [copied, setCopied] = useState<number | null>(null);

  if (analysis.outcome.kind !== 'failure') return null;

  const run = async () => {
    setState({ kind: 'loading' });
    try {
      setState({ kind: 'done', fix: await client.fixTransaction(envelopeXdr, analysis) });
    } catch (e) {
      setState({ kind: 'error', message: (e as Error).message });
    }
  };

  return (
    <section className="erst-fix" aria-live="polite">
      {state.kind === 'idle' && (
        <div className="erst-row erst-spread">
          <div>
            <h3 className="erst-fix-title">Fix it</h3>
            <p className="erst-muted">Erstt can build a corrected transaction for you to sign, when one exists.</p>
          </div>
          <button type="button" className="erst-primary" onClick={run}>
            Find a fix
          </button>
        </div>
      )}
      {state.kind === 'loading' && <p className="erst-muted">Building and checking a fix against the live network…</p>}
      {state.kind === 'error' && <p className="erst-error">Could not build a fix: {state.message}</p>}
      {state.kind === 'done' && !state.fix.fixable && (
        <>
          <h3 className="erst-fix-title">No transaction can fix this one</h3>
          <p>{state.fix.reason}</p>
        </>
      )}
      {state.kind === 'done' && state.fix.fixable && (
        <>
          <h3 className="erst-fix-title">{state.fix.title}</h3>
          <p>{state.fix.description}</p>
          <p className={state.fix.verified ? 'erst-ok-text' : 'erst-muted'}>
            {state.fix.verified ? 'Checked: this fix simulates successfully against the live network.' : 'Built, but not simulated.'}
          </p>
          {state.fix.notes.length > 0 && (
            <ul className="erst-list">
              {state.fix.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
          <ol className="erst-ops">
            {state.fix.steps.map((step, i) => (
              <li key={i}>
                <p className="erst-step-title">{step.purpose}</p>
                <div className="erst-row">
                  {onSign ? (
                    <button type="button" className="erst-primary" onClick={() => onSign(step.xdr, { purpose: step.purpose, index: i })}>
                      Sign in wallet
                    </button>
                  ) : (
                    <a className="erst-primary" href={sep7Link(step.xdr, analysis.network)}>
                      Open in wallet
                    </a>
                  )}
                  <button
                    type="button"
                    className="erst-ghost"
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
          <p className="erst-muted">Unsigned. Your wallet shows the transaction and asks you to approve it.</p>
        </>
      )}
    </section>
  );
}
