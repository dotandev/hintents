// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

'use client';

import type { ExplainResult } from '@erst/client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import AnalysisView from '@/components/AnalysisView';
import FixPanel from '@/components/FixPanel';
import LookupForm from '@/components/LookupForm';
import Skeleton from '@/components/Skeleton';
import styles from '@/components/states.module.css';
import { client, explorerUrl, isNetwork, networkLabel, type Network } from '@/lib/erst';

type State =
  | { kind: 'loading' }
  | { kind: 'done'; result: ExplainResult }
  | { kind: 'not_found'; elsewhere: Network | null; retention?: { oldestLedger: number; latestLedger: number } }
  | { kind: 'error'; message: string };

function Explain() {
  const params = useSearchParams();
  const network: Network = isNetwork(params.get('network')) ? (params.get('network') as Network) : 'mainnet';
  const hash = (params.get('hash') ?? '').toLowerCase();
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    if (!/^[0-9a-f]{64}$/.test(hash)) {
      setState({ kind: 'error', message: 'That is not a transaction hash (64 hexadecimal characters).' });
      return;
    }
    let cancelled = false;
    setState({ kind: 'loading' });
    (async () => {
      try {
        const result = await client(network).explainTransaction(hash, { deep: true });
        if (cancelled) return;
        if (result.status === 'found') {
          setState({ kind: 'done', result });
          return;
        }
        // Not on this network: check the other one before giving up.
        const other: Network = network === 'mainnet' ? 'testnet' : 'mainnet';
        const there = await client(other).getTransaction(hash).catch(() => null);
        if (!cancelled) setState({ kind: 'not_found', elsewhere: there?.tx ? other : null, retention: result.retention });
      } catch (e) {
        if (!cancelled) setState({ kind: 'error', message: `Could not reach ${networkLabel(network)} RPC (${(e as Error).message}). Try again in a moment.` });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [hash, network]);

  return (
    <div className={styles.page}>
      <p className={styles.crumbs}>
        <Link href="/">Erst Guard</Link>
        <span aria-hidden="true">/</span>
        <span>{networkLabel(network)}</span>
        <span aria-hidden="true">/</span>
        <span className={styles.hash}>{hash}</span>
      </p>

      {state.kind === 'loading' && <Skeleton label="Fetching and analyzing the transaction" />}
      {state.kind === 'done' && state.result.analysis && (
        <>
          <AnalysisView analysis={state.result.analysis} replay={state.result.replay} />
          {state.result.envelopeXdr && <FixPanel network={network} envelopeXdr={state.result.envelopeXdr} analysis={state.result.analysis} />}
          <p className={styles.crumbs}>
            <a href={explorerUrl(network, hash)}>Open in the Erst explorer</a>
          </p>
        </>
      )}
      {state.kind === 'not_found' && (
        <div className={styles.panel}>
          <h2>Not found on {networkLabel(network)}</h2>
          {state.elsewhere ? (
            <>
              <p>This transaction is on {networkLabel(state.elsewhere)}.</p>
              <Link className={styles.link} href={`/tx/?network=${state.elsewhere}&hash=${hash}`}>
                Explain it on {networkLabel(state.elsewhere)}
              </Link>
            </>
          ) : (
            <p>
              Check the hash. Public RPC keeps about a week of history
              {state.retention ? ` (ledgers ${state.retention.oldestLedger.toLocaleString()} to ${state.retention.latestLedger.toLocaleString()})` : ''}, so
              older transactions are not available here.
            </p>
          )}
        </div>
      )}
      {state.kind === 'error' && (
        <div className={styles.panel}>
          <h2>Something went wrong</h2>
          <p>{state.message}</p>
          <div className={styles.again}>
            <LookupForm initialNetwork={network} />
          </div>
        </div>
      )}
    </div>
  );
}

export default function TxPage() {
  return (
    <Suspense fallback={<Skeleton label="Loading" />}>
      <Explain />
    </Suspense>
  );
}
