// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// Puts the Erstt pre-sign check in front of any signer with the Stellar
// Wallets Kit shape: signTransaction(xdr, { networkPassphrase, address })
// returning { signedTxXdr }. Works with the kit's static v2 class, a v1 kit
// instance, or any wallet adapter that follows the same shape, without
// depending on the kit itself.

import type { RuleContext, TransactionAnalysis, Verdict } from '@erstt/core';
import type { ErstClient } from './index.js';

export interface SignOptions {
  networkPassphrase?: string;
  address?: string;
  [key: string]: unknown;
}

export interface TransactionSigner {
  signTransaction(xdr: string, opts?: SignOptions): Promise<{ signedTxXdr: string; signerAddress?: string }>;
}

/** Thrown when the check's verdict is "block": the wallet is never asked to sign. */
export class ErstBlockedError extends Error {
  constructor(readonly analysis: TransactionAnalysis) {
    super(analysis.findings?.find((f) => f.blocking)?.title ?? 'Erstt blocked this transaction.');
    this.name = 'ErstBlockedError';
  }
}

/** Thrown when the user declines in the review. */
export class ErstRejectedError extends Error {
  constructor(readonly analysis: TransactionAnalysis | null) {
    super('The user declined to sign after reviewing the transaction.');
    this.name = 'ErstRejectedError';
  }
}

export interface ErstReviewOptions {
  client: ErstClient;
  /**
   * Shows the analysis to the user and resolves true to sign, false to stop.
   * Called for "confirm" and, unless autoApprove is set, for "proceed" and
   * "block" (so the user sees why it was stopped). @erstt/react's useReviewer
   * provides one. A "block" verdict stops signing whatever this returns.
   */
  review: (analysis: TransactionAnalysis, xdr: string) => Promise<boolean>;
  /** Extra rule context: address history, denylists, contract facts. The signing address is added. */
  context?: RuleContext | ((xdr: string, opts: SignOptions) => RuleContext | Promise<RuleContext>);
  /** Sign "proceed" transactions without showing the review. Default false. */
  autoApprove?: boolean;
  /**
   * When the check cannot run (RPC unreachable): "closed" (default) refuses to
   * sign; "open" signs without a check.
   */
  failMode?: 'open' | 'closed';
}

const REVIEW: Record<Verdict, 'always' | 'unless-auto'> = { block: 'always', confirm: 'always', proceed: 'unless-auto' };

/**
 * Returns a signer that checks every transaction with Erstt before the wallet
 * sees it. Everything other than signTransaction passes through unchanged.
 *
 *   const kit = withErstReview(StellarWalletsKit, { client: erst, review });
 *   await kit.signTransaction(xdr, { networkPassphrase, address });
 */
export function withErstReview<S extends TransactionSigner>(signer: S, options: ErstReviewOptions): S {
  const signTransaction = async (xdr: string, opts: SignOptions = {}) => {
    const extra = typeof options.context === 'function' ? await options.context(xdr, opts) : options.context ?? {};
    let analysis: TransactionAnalysis;
    try {
      analysis = await options.client.checkTransaction(xdr, { ...extra, account: extra.account ?? opts.address });
    } catch (e) {
      if (options.failMode === 'open') return signer.signTransaction(xdr, opts);
      throw new Error(`Erstt could not check this transaction, so it was not signed: ${(e as Error).message}`);
    }

    const verdict = analysis.verdict ?? 'proceed';
    if (REVIEW[verdict] === 'always' || !options.autoApprove) {
      const approved = await options.review(analysis, xdr);
      if (verdict === 'block') throw new ErstBlockedError(analysis);
      if (!approved) throw new ErstRejectedError(analysis);
    }
    return signer.signTransaction(xdr, opts);
  };

  // A Proxy keeps every other member (static kit methods included) working,
  // bound to the original so `this` stays the kit.
  return new Proxy(signer, {
    get(target, prop, receiver) {
      if (prop === 'signTransaction') return signTransaction;
      const value = Reflect.get(target, prop, receiver) as unknown;
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}
