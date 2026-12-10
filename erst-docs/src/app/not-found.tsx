// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import Link from 'next/link';
import styles from '@/components/chrome.module.css';

export const metadata = { title: 'Page not found' };

export default function NotFound() {
  return (
    <main className={styles.main}>
      <div className={`${styles.notFound} prose`}>
        <p className={styles.breadcrumb}>404</p>
        <h1 className={styles.title}>Page not found</h1>
        <p className={styles.lede}>
          This page does not exist or has moved. Try the search, or start from the{' '}
          <Link href="/">introduction</Link> or the <Link href="/reference/cli/overview/">CLI reference</Link>.
        </p>
      </div>
    </main>
  );
}
