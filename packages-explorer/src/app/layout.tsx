// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import './globals.css';
import React from 'react';
import { Inter_Tight, JetBrains_Mono } from 'next/font/google';
import SiteNav from '@/components/SiteNav';
import MotionProvider from '@/components/MotionProvider';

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

export const metadata = {
  title: 'Erstt explorer: decode Soroban failures',
  description:
    'Decode failed Soroban transactions, check contract health and archive dates, and diff contract versions for breaking changes, straight from Soroban RPC.',
};

const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem('erst-theme');if(t==='light'||t==='dark'){document.documentElement.setAttribute('data-theme',t);}}catch(e){}})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${interTight.variable} ${jetbrainsMono.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="antialiased min-h-screen flex flex-col font-sans bg-bg text-fg">
        <MotionProvider>
          <SiteNav />
          <main className="flex-grow">{children}</main>
          <footer className="border-t border-line">
            <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 flex flex-col sm:flex-row gap-2 sm:items-center justify-between text-xs text-fg-muted">
              <p>Reads public data from Soroban RPC and, for build verification, the GitHub API. Nothing else leaves your browser.</p>
              <p className="font-mono">
                Part of{' '}
                <a href="https://erstt.xyz" className="text-fg-secondary hover:text-fg underline-offset-2 hover:underline">
                  erst
                </a>
              </p>
            </div>
          </footer>
        </MotionProvider>
      </body>
    </html>
  );
}
