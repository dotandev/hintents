// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import LookupForm from '@/components/LookupForm';
import styles from './page.module.css';

export default function Home() {
  return (
    <div className={styles.home}>
      <section className={styles.hero}>
        <h1 className={styles.h1}>Understand any Stellar transaction.</h1>
        <p className={styles.lede}>
          See what it did, why it failed and what to do next. Or check a transaction before you sign it: whether it will
          work, what will leave your account, and who has to approve.
        </p>
        <LookupForm autoFocus />
      </section>

      <section className={styles.cards} aria-label="What Erstt Guard does">
        <article className={styles.card}>
          <h2>Plain answers</h2>
          <p>
            &ldquo;Not enough funds: add 12 USDC or lower the amount&rdquo; instead of <code>Error(Contract, #10)</code>.
            Contract errors are named from the contract&apos;s own published spec.
          </p>
        </article>
        <article className={styles.card}>
          <h2>Before you sign</h2>
          <p>
            Paste an unsigned transaction to simulate it against the live network. Nothing is submitted, nothing is
            signed, and no fee is charged.
          </p>
        </article>
        <article className={styles.card}>
          <h2>Every asset, accounted for</h2>
          <p>
            What moves is read from the network&apos;s own token events, and checked in our test suite against the
            balances the ledger recorded.
          </p>
        </article>
      </section>
    </div>
  );
}
