// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import type { Metadata, Viewport } from 'next';
import { Inter_Tight, JetBrains_Mono } from 'next/font/google';
import TopBar from '@/components/TopBar';
import Sidebar from '@/components/Sidebar';
import { NavProvider } from '@/components/NavState';
import { navigation, siteDescription, SITE_URL } from '@/lib/content';
import { GITHUB_URL } from '@/components/links';
import styles from '@/components/chrome.module.css';
import './globals.css';

const interTight = Inter_Tight({
  subsets: ['latin'],
  variable: '--font-sans',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: 'Erstt docs', template: '%s · Erstt docs' },
  description: siteDescription(),
};

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: dark)', color: '#08090a' },
    { media: '(prefers-color-scheme: light)', color: '#ffffff' },
  ],
};

// Runs before first paint so a stored light/dark choice applies without a
// flash. Same storage key as erst-ui.
const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem('erst-theme');if(t==='light'||t==='dark'){document.documentElement.setAttribute('data-theme',t);}}catch(e){}})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const tabs = navigation();
  return (
    <html lang="en" className={`${interTight.variable} ${jetbrainsMono.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body>
        <NavProvider>
          <TopBar />
          <div className={styles.layout}>
            <Sidebar tabs={tabs} />
            {children}
          </div>
          <footer className={styles.siteFooter}>
            <div className={styles.siteFooterInner}>
              <span>Erstt is open source under the Apache 2.0 license.</span>
              <span>
                <a href={GITHUB_URL}>GitHub</a> · <a href="https://erstt.xyz">erstt.xyz</a>
              </span>
            </div>
          </footer>
        </NavProvider>
      </body>
    </html>
  );
}
