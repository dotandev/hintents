// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import type { Metadata } from 'next';
import { Inter, JetBrains_Mono } from 'next/font/google';
import Link from 'next/link';
import '@erstt/react/styles.css';
import './globals.css';
import styles from './layout.module.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' });
const mono = JetBrains_Mono({ subsets: ['latin'], variable: '--font-mono-face', display: 'swap' });

export const metadata: Metadata = {
  title: 'Erstt Guard: understand any Stellar transaction',
  description: 'See what a Stellar transaction did, why it failed and how to fix it. Check a transaction before you sign it.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${mono.variable}`}>
      <body>
        <header className={styles.header}>
          <Link href="/" className={styles.brand} aria-label="Erstt Guard home">
            <svg width="22" height="22" viewBox="0 0 20 20" aria-hidden="true">
              <rect width="20" height="20" rx="5" fill="currentColor" />
              <path d="M6 5h8M6 10h6M6 15h8" stroke="var(--bg)" strokeWidth="2.2" strokeLinecap="round" />
            </svg>
            <span>Erstt Guard</span>
          </Link>
          <nav className={styles.nav} aria-label="Main">
            <Link href="/check/">Check before signing</Link>
            <Link href="/demo/">Wallet demo</Link>
            <a href="https://docs.erstt.xyz">Docs</a>
            <a href="https://github.com/dotandev/hintents">GitHub</a>
          </nav>
        </header>
        <main className={styles.main}>{children}</main>
        <footer className={styles.footer}>
          <p>
            Erstt Guard never asks for your keys and never signs anything. Lookups go straight from your browser to public
            Stellar RPC.
          </p>
          <p>
            Built on the open-source <a href="https://erstt.xyz">Erstt</a> SDK.
          </p>
        </footer>
      </body>
    </html>
  );
}
