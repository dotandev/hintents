// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import LedgerRiver from '@/components/LedgerRiver';
import LookupForm from '@/components/LookupForm';
import Translate from '@/components/Translate';
import styles from './page.module.css';

export default function Home() {
  return (
    <div className={styles.home}>
      <section className={styles.hero}>
        <h1 className={styles.h1}>
          See through any <span className={styles.glass}>Stellar transaction</span>.
        </h1>
        <p className={styles.lede}>
          What it did, why it failed and what to do next. Or check one before you sign: whether it will work, what leaves
          your account, and who has to approve.
        </p>
        <LookupForm autoFocus />
      </section>

      <LedgerRiver />

      <Translate />

      <ul className={styles.promises} aria-label="How Erstt Guard works">
        <li>Never asks for your keys</li>
        <li>Never signs anything</li>
        <li>Talks straight to Stellar&apos;s public APIs</li>
        <li>Open source</li>
      </ul>
    </div>
  );
}
