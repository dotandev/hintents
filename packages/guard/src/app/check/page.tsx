// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

'use client';

import type { TransactionAnalysis } from '@erst/core';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import AnalysisView from '@/components/AnalysisView';
import FixPanel from '@/components/FixPanel';
import LookupForm, { ENVELOPE_KEY } from '@/components/LookupForm';
import Skeleton from '@/components/Skeleton';
import styles from '@/components/states.module.css';
import { client, isNetwork, networkLabel, type Network } from '@/lib/erst';

type State = { kind: 'empty' } | { kind: 'loading' } | { kind: 'done'; analysis: TransactionAnalysis; xdr: string } | { kind: 'error'; message: string };

function Check() {
  const params = useSearchParams();
  const network: Network = isNetwork(params.get('network')) ? (params.get('network') as Network) : 'mainnet';
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    let xdr = params.get('xdr');
    if (!xdr) {
      try {
        xdr = sessionStorage.getItem(ENVELOPE_KEY);
      } catch {
        xdr = null;
      }
    }
    if (!xdr) {
      setState({ kind: 'empty' });
      return;
    }
    let cancelled = false;
    setState({ kind: 'loading' });
    client(network)
      .checkTransaction(xdr)
      .then((analysis) => !cancelled && setState({ kind: 'done', analysis, xdr: xdr as string }))
      .catch((e: Error) => {
        if (cancelled) return;
        const msg = /xdr|decode|invalid/i.test(e.message)
          ? 'That does not look like a valid Stellar transaction. Copy the full XDR from your wallet or app and try again.'
          : `Could not simulate on ${networkLabel(network)} (${e.message}).`;
        setState({ kind: 'error', message: msg });
      });
    return () => {
      cancelled = true;
    };
  }, [params, network]);

  return (
    <div className={styles.page}>
      <p className={styles.crumbs}>
        <Link href="/">Erst Guard</Link>
        <span aria-hidden="true">/</span>
        <span>Check before signing · {networkLabel(network)}</span>
      </p>
      {state.kind === 'empty' && (
        <div className={styles.panel}>
          <h2>Check a transaction before you sign it</h2>
          <p>
            Paste the transaction your wallet or app is about to sign (base64 XDR). Erst Guard simulates it against the live
            network and tells you whether it will work, what will move, and who has to approve. Nothing is signed or submitted.
          </p>
          <div className={styles.again}>
            <LookupForm initialNetwork={network} autoFocus />
          </div>
        </div>
      )}
      {state.kind === 'loading' && <Skeleton label="Simulating the transaction" />}
      {state.kind === 'done' && (
        <>
          <AnalysisView analysis={state.analysis} />
          <FixPanel network={network} envelopeXdr={state.xdr} analysis={state.analysis} />
        </>
      )}
      {state.kind === 'error' && (
        <div className={styles.panel}>
          <h2>Could not check this transaction</h2>
          <p>{state.message}</p>
          <div className={styles.again}>
            <LookupForm initialNetwork={network} />
          </div>
        </div>
      )}
    </div>
  );
}

export default function CheckPage() {
  return (
    <Suspense fallback={<Skeleton label="Loading" />}>
      <Check />
    </Suspense>
  );
}
