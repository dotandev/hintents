// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { client } from '@/lib/erst';
import styles from './LedgerRiver.module.css';

type Ledger = { seq: number; ok: number; failed: number };
type HorizonLedger = { sequence: number; successful_transaction_count: number; failed_transaction_count: number };

const HORIZON = 'https://horizon.stellar.org';
const KEEP = 18;
const CAP = 240; // dots per column: 8 wide by 30 tall
const POLL_MS = 5000;

/** Deterministic scatter: which of a column's dots are the failed ones. */
function failedSlots(seq: number, total: number, failed: number): Set<number> {
  const slots = new Set<number>();
  let x = seq % 2147483647 || 1;
  while (slots.size < Math.min(failed, total)) {
    x = (x * 48271) % 2147483647;
    slots.add(x % total);
  }
  return slots;
}

async function ledgers(limit: number): Promise<Ledger[]> {
  const res = await fetch(`${HORIZON}/ledgers?order=desc&limit=${limit}`);
  if (!res.ok) throw new Error(`Horizon ${res.status}`);
  const body = (await res.json()) as { _embedded: { records: HorizonLedger[] } };
  return body._embedded.records
    .map((r) => ({ seq: r.sequence, ok: r.successful_transaction_count, failed: r.failed_transaction_count }))
    .reverse();
}

/** The hash of the n-th failed transaction in a ledger, from RPC (which the explanation page also uses). */
async function nthFailure(seq: number, n: number): Promise<string | null> {
  const rpc = client('mainnet');
  const failed: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 3; page++) {
    const res = await rpc.rpc<{ transactions: { status: string; txHash: string; ledger: number }[]; cursor?: string }>(
      'getTransactions',
      cursor ? { pagination: { cursor, limit: 200 } } : { startLedger: seq, pagination: { limit: 200 } },
    );
    for (const t of res.transactions) if (t.ledger === seq && t.status === 'FAILED') failed.push(t.txHash);
    const last = res.transactions[res.transactions.length - 1];
    if (!last || last.ledger > seq || !res.cursor) break;
    cursor = res.cursor;
  }
  return failed.length ? failed[n % failed.length] : null;
}

/**
 * Real mainnet ledgers as they close: one column per ledger, one dot per
 * transaction, failed ones glowing. Counts come from Horizon (a few KB per
 * ledger); clicking a failed dot fetches that ledger's failures once and
 * opens the explanation. If the network cannot be reached, the river says so
 * rather than inventing data.
 */
export default function LedgerRiver() {
  const router = useRouter();
  const [columns, setColumns] = useState<Ledger[]>([]);
  const [status, setStatus] = useState<'loading' | 'live' | 'offline'>('loading');
  const [opening, setOpening] = useState<string | null>(null);
  const ref = useRef<HTMLElement>(null);
  const visible = useRef(true);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([e]) => {
      visible.current = e.isIntersecting;
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let failures = 0;
    let first = true;

    const tick = async () => {
      if (!document.hidden && visible.current) {
        try {
          const fresh = await ledgers(first ? KEEP : 2);
          first = false;
          failures = 0;
          if (!stopped) {
            setColumns((prev) => {
              const newest = prev.length ? prev[prev.length - 1].seq : 0;
              const add = fresh.filter((l) => l.seq > newest);
              return add.length ? [...prev, ...add].slice(-KEEP) : prev;
            });
            setStatus('live');
          }
        } catch {
          failures += 1;
          if (!stopped && failures >= 2) setStatus('offline');
        }
      }
      if (!stopped) timer = setTimeout(tick, POLL_MS);
    };
    tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, []);

  const open = async (seq: number, n: number) => {
    setOpening(`Finding that failure in ledger ${seq.toLocaleString()}…`);
    try {
      const hash = await nthFailure(seq, n);
      if (hash) router.push(`/tx/?network=mainnet&hash=${hash}`);
      else setOpening('That ledger has left the RPC window. Try a newer one.');
    } catch {
      setOpening('Could not reach mainnet RPC. Try again in a moment.');
    }
  };

  const latest = columns[columns.length - 1];
  const total = columns.reduce((n, c) => n + c.ok + c.failed, 0);
  const failed = columns.reduce((n, c) => n + c.failed, 0);

  return (
    <section ref={ref} className={styles.river} aria-labelledby="river-title">
      <div className={styles.head}>
        <p id="river-title" className={styles.title}>
          <span className={styles.live} data-status={status} aria-hidden="true" />
          {status === 'offline' ? 'Mainnet is not reachable right now' : 'Mainnet, live'}
        </p>
        {latest && (
          <p className={styles.stats}>
            Last {columns.length} ledgers: <span className={styles.num}>{total.toLocaleString()}</span> transactions,{' '}
            <span className={`${styles.num} ${styles.bad}`}>{failed.toLocaleString()}</span> failed
          </p>
        )}
      </div>

      <div className={styles.lanes} aria-hidden="true">
        {status === 'loading' && columns.length === 0 && <p className={styles.waiting}>Listening for the next ledger…</p>}
        {columns.map((c, i) => {
          const fromRight = columns.length - 1 - i;
          const all = c.ok + c.failed;
          const shown = Math.min(all, CAP);
          const shownFailed = all > CAP ? Math.max(c.failed ? 1 : 0, Math.round((c.failed * CAP) / all)) : c.failed;
          const slots = failedSlots(c.seq, shown, shownFailed);
          let k = 0;
          return (
            <div
              key={c.seq}
              className={styles.column}
              style={{ transform: `translateX(calc(-${fromRight} * var(--col-step)))` }}
              title={`Ledger ${c.seq.toLocaleString()}: ${c.ok} went through, ${c.failed} failed`}
            >
              <div className={styles.inner}>
                <div className={styles.cells}>
                  {Array.from({ length: shown }, (_, j) => {
                    const delay = { animationDelay: `${Math.min(j, 60) * 5}ms` };
                    if (!slots.has(j)) return <span key={j} className={styles.ok} style={delay} />;
                    const nth = k++;
                    return <span key={j} className={styles.fail} style={delay} onClick={() => open(c.seq, nth)} />;
                  })}
                </div>
                <span className={styles.seq}>{String(c.seq).slice(-4)}</span>
              </div>
            </div>
          );
        })}
        <div className={styles.beam} />
      </div>

      <div className={styles.foot}>
        <p className={styles.legend}>
          <span className={styles.keyOk} aria-hidden="true" /> went through
          <span className={styles.keyFail} aria-hidden="true" /> failed, and still paid its fee
        </p>
        <p className={styles.hint} role="status">
          {opening ?? 'Click a red dot to see why it failed.'}
        </p>
      </div>
    </section>
  );
}
