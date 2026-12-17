// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import Link from 'next/link';
import { Icon } from './Icon';
import { MenuButton } from './NavState';
import SearchDialog from './SearchDialog';
import ThemeToggle from './ThemeToggle';
import { GITHUB_URL, SITE_LINKS } from './links';
import styles from './chrome.module.css';

export function LogoMark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true">
      <rect width="20" height="20" rx="5" fill="var(--accent)" />
      <path d="M6 5h8M6 10h6M6 15h8" stroke="var(--accent-foreground)" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}

export default function TopBar() {
  return (
    <header className={styles.topbar}>
      <div className={styles.topbarInner}>
        <MenuButton />
        <Link href="/" className={styles.brand} aria-label="Erstt docs home">
          <LogoMark />
          <span className={styles.brandName}>Erstt</span>
          <span className={styles.brandTag}>Docs</span>
        </Link>
        <div className={styles.topbarSearch}>
          <SearchDialog />
        </div>
        <nav className={styles.topLinks} aria-label="Erstt sites">
          {SITE_LINKS.map((l) =>
            l.href.startsWith('/') ? (
              <Link key={l.label} href={l.href} className={styles.topLink}>
                {l.label}
              </Link>
            ) : (
              <a key={l.label} href={l.href} className={styles.topLink}>
                {l.label}
              </a>
            ),
          )}
        </nav>
        <div className={styles.topActions}>
          <a href={GITHUB_URL} className={styles.iconButton} aria-label="Erstt on GitHub" title="GitHub">
            <Icon icon="github" size={15} />
          </a>
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}
