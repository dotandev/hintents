// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import type { Metadata } from 'next';
import { Bricolage_Grotesque, Inter, JetBrains_Mono } from 'next/font/google';
import Link from 'next/link';
import '@erstt/react/styles.css';
import './globals.css';
import styles from './layout.module.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' });
const display = Bricolage_Grotesque({ subsets: ['latin'], variable: '--font-display-face', display: 'swap', weight: ['600', '700'] });
const mono = JetBrains_Mono({ subsets: ['latin'], variable: '--font-mono-face', display: 'swap' });

export const metadata: Metadata = {
  title: 'Erstt Guard: understand any Stellar transaction',
  description: 'See what a Stellar transaction did, why it failed and how to fix it. Check a transaction before you sign it.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${display.variable} ${mono.variable}`}>
      <body>
        <header className={styles.header}>
          <Link href="/" className={styles.brand} aria-label="Erstt Guard home">
            <svg className={styles.mark} width="24" height="24" viewBox="0 0 20 20" aria-hidden="true">
              <rect width="20" height="20" rx="5" fill="currentColor" />
              <path pathLength={1} d="M6 5h8" />
              <path pathLength={1} d="M6 10h6" />
              <path pathLength={1} d="M6 15h8" />
            </svg>
            <span>
              Erstt <span className={styles.product}>Guard</span>
            </span>
          </Link>
          <nav className={styles.nav} aria-label="Main">
            <Link href="/check/">
              Check<span className={styles.long}> before signing</span>
            </Link>
            <Link href="/demo/">
              <span className={styles.long}>Wallet demo</span>
              <span className={styles.short}>Demo</span>
            </Link>
            <a href="https://docs.erstt.xyz">Docs</a>
            <a href="https://github.com/dotandev/hintents">GitHub</a>
          </nav>
        </header>
        <main className={styles.main}>{children}</main>
        <footer className={styles.footer}>
          <p>
            Erstt Guard never asks for your keys and never signs anything. Lookups go straight from your browser to public
            Stellar RPC; the live view reads ledger counts from Horizon.
          </p>
          <p>
            Built on the open-source <a href="https://erstt.xyz">Erstt</a> SDK.
          </p>
        </footer>
      </body>
    </html>
  );
}
