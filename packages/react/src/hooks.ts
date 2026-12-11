// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import type { ErstClient, ExplainResult } from '@erstt/client';
import type { RuleContext, TransactionAnalysis } from '@erstt/core';
import { useEffect, useState } from 'react';

export type AsyncState<T> = { status: 'idle' } | { status: 'loading' } | { status: 'done'; data: T } | { status: 'error'; error: Error };

/**
 * Checks an envelope before signing whenever it changes. Pass a stable
 * `context` (memoize it) so the check does not rerun on every render.
 */
export function useTransactionCheck(client: ErstClient, envelopeXdr: string | null | undefined, context?: RuleContext): AsyncState<TransactionAnalysis> {
  const [state, setState] = useState<AsyncState<TransactionAnalysis>>({ status: 'idle' });
  useEffect(() => {
    if (!envelopeXdr) {
      setState({ status: 'idle' });
      return;
    }
    let cancelled = false;
    setState({ status: 'loading' });
    client
      .checkTransaction(envelopeXdr, context)
      .then((data) => !cancelled && setState({ status: 'done', data }))
      .catch((error: Error) => !cancelled && setState({ status: 'error', error }));
    return () => {
      cancelled = true;
    };
  }, [client, envelopeXdr, context]);
  return state;
}

/** Explains a confirmed transaction whenever the hash changes. */
export function useExplanation(client: ErstClient, hash: string | null | undefined, opts: { deep?: boolean } = {}): AsyncState<ExplainResult> {
  const [state, setState] = useState<AsyncState<ExplainResult>>({ status: 'idle' });
  const deep = opts.deep ?? false;
  useEffect(() => {
    if (!hash) {
      setState({ status: 'idle' });
      return;
    }
    let cancelled = false;
    setState({ status: 'loading' });
    client
      .explainTransaction(hash, { deep })
      .then((data) => !cancelled && setState({ status: 'done', data }))
      .catch((error: Error) => !cancelled && setState({ status: 'error', error }));
    return () => {
      cancelled = true;
    };
  }, [client, hash, deep]);
  return state;
}
