// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

'use client';

import { useEffect, useState } from 'react';
import styles from './Translate.module.css';

/** What the network says, and what Erstt Guard says instead. */
const PAIRS = [
  { raw: 'op_underfunded', plain: 'Not enough funds.', next: 'Add XLM to the account, or send a smaller amount.' },
  { raw: 'Error(Contract, #10)', plain: 'Not enough balance of this token.', next: 'Add more of it, or lower the amount.' },
  { raw: 'tx_bad_seq', plain: 'This transaction is out of date.', next: 'Another one from this account went first. Build it again.' },
  { raw: 'op_no_trust', plain: 'The recipient has not added this asset.', next: 'They need to add it (a trustline) before they can receive it.' },
  { raw: 'op_under_dest_min', plain: 'The price moved.', next: 'Get a fresh quote, or allow a little more slippage.' },
  { raw: 'Error(Storage, MissingValue)', plain: 'Some contract data was archived.', next: 'Restore it, then retry. Erstt can build both steps.' },
];

export default function Translate() {
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduced(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    if (paused || reduced) return;
    const t = setInterval(() => setI((n) => (n + 1) % PAIRS.length), 3600);
    return () => clearInterval(t);
  }, [paused, reduced]);

  if (reduced) {
    return (
      <section className={styles.wrap} aria-label="From error codes to plain answers">
        <ul className={styles.list}>
          {PAIRS.map((p) => (
            <li key={p.raw}>
              <code className={styles.rawStatic}>{p.raw}</code> <span className={styles.plainStatic}>{p.plain}</span>
            </li>
          ))}
        </ul>
      </section>
    );
  }

  const p = PAIRS[i];
  return (
    <section
      className={styles.wrap}
      aria-label="From error codes to plain answers"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <div className={styles.stage}>
        <p className={styles.side}>The network says</p>
        <code key={`raw-${i}`} className={styles.raw}>
          {p.raw}
        </code>
      </div>
      <div className={styles.arrow} aria-hidden="true">
        <span key={`beam-${i}`} className={styles.pulse} />
      </div>
      <div className={styles.stage}>
        <p className={styles.side}>Erstt Guard says</p>
        <p key={`plain-${i}`} className={styles.plain}>
          <strong>{p.plain}</strong> <span>{p.next}</span>
        </p>
      </div>
      <div className={styles.dots} role="group" aria-label="Examples">
        {PAIRS.map((q, n) => (
          <button
            key={q.raw}
            type="button"
            aria-pressed={n === i}
            aria-label={`Show ${q.raw}`}
            className={styles.dot}
            onClick={() => setI(n)}
          />
        ))}
      </div>
    </section>
  );
}
