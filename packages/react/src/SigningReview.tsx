// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import type { ErstClient } from '@erstt/client';
import type { RuleContext, TransactionAnalysis, Verdict } from '@erstt/core';
import { useState } from 'react';
import { useTransactionCheck } from './hooks.js';
import { TransactionView } from './TransactionView.js';

/** The verdict rule the review enforces: block never, confirm after acknowledgement, proceed always. */
export function canApprove(verdict: Verdict, acknowledged: boolean): boolean {
  return verdict === 'proceed' || (verdict === 'confirm' && acknowledged);
}

export interface SigningReviewProps {
  client: ErstClient;
  /** The unsigned transaction the user is about to sign. */
  envelopeXdr: string;
  /** What only your app knows: the user's account, address history, denylists, contract facts. Memoize it. */
  context?: RuleContext;
  /**
   * Called when the user approves; your wallet signs and submits. `analysis`
   * is null only when the check could not run and failMode is 'open'.
   */
  onApprove: (analysis: TransactionAnalysis | null) => void;
  onReject: () => void;
  /**
   * What to do when the check itself cannot run (RPC unreachable).
   * 'closed' (default) disables approval; 'open' allows it with a warning.
   */
  failMode?: 'open' | 'closed';
}

/**
 * The pre-sign review a wallet shows: runs the check, renders the result and
 * enforces the verdict. "block" disables approval, "confirm" requires an
 * explicit acknowledgement, "proceed" approves directly.
 */
export function SigningReview({ client, envelopeXdr, context, onApprove, onReject, failMode = 'closed' }: SigningReviewProps) {
  const check = useTransactionCheck(client, envelopeXdr, context);

  if (check.status === 'idle' || check.status === 'loading') {
    return (
      <div className="erst-review" aria-busy="true">
        <p className="erst-muted" role="status">
          Checking this transaction against the live network…
        </p>
        <div className="erst-review-actions">
          <button type="button" className="erst-ghost" onClick={onReject}>
            Cancel
          </button>
        </div>
      </div>
    );
  }

  if (check.status === 'error') {
    const allowed = failMode === 'open';
    return (
      <div className="erst-review">
        <section className="erst-outcome" data-state="neutral">
          <p className="erst-status">Could not check</p>
          <h2 className="erst-title">This transaction could not be checked.</h2>
          <p className="erst-message">{check.error.message}</p>
        </section>
        <div className="erst-review-actions">
          <button type="button" className="erst-ghost" onClick={onReject}>
            Cancel
          </button>
          {allowed && (
            <button type="button" className="erst-primary" onClick={() => onApprove(null)}>
              Sign without a check
            </button>
          )}
        </div>
      </div>
    );
  }

  return <ReviewSheet analysis={check.data} onApprove={() => onApprove(check.data)} onReject={onReject} />;
}

export interface ReviewSheetProps {
  analysis: TransactionAnalysis;
  onApprove: () => void;
  onReject: () => void;
}

/**
 * The review for an analysis you already have, enforcing its verdict: "block"
 * offers only Close, "confirm" needs an acknowledgement, "proceed" signs.
 */
export function ReviewSheet({ analysis, onApprove, onReject }: ReviewSheetProps) {
  const [acknowledged, setAcknowledged] = useState(false);
  const verdict = analysis.verdict ?? 'proceed';
  const approvable = canApprove(verdict, acknowledged);
  return (
    <div className="erst-review">
      <TransactionView analysis={analysis} hideDeveloperDetails />
      {verdict === 'confirm' && (
        <label className="erst-ack">
          <input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} />
          I have read the points above and want to sign.
        </label>
      )}
      <div className="erst-review-actions">
        <button type="button" className="erst-ghost" onClick={onReject}>
          {verdict === 'block' ? 'Close' : 'Reject'}
        </button>
        {verdict !== 'block' && (
          <button type="button" className="erst-primary" disabled={!approvable} onClick={onApprove}>
            {verdict === 'confirm' ? 'Sign anyway' : 'Sign'}
          </button>
        )}
      </div>
    </div>
  );
}
