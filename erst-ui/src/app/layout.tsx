// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { Inter_Tight, JetBrains_Mono } from 'next/font/google';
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

export const metadata = {
  title: 'Erstt — your Stellar companion from build to deployment',
  description:
    'Erstt is your Stellar companion from build to deployment: write contracts in the playground, test against real ledger state, price a deployment, replay failed Soroban transactions down to the Rust line, and keep quantum-ready signed audit logs. Works from the CLI, VS Code and AI agents over MCP.',
};

// Runs before hydration so a stored light/dark choice applies before first
// paint — otherwise the page would flash the default dark theme first.
const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem('erst-theme');if(t==='light'||t==='dark'){document.documentElement.setAttribute('data-theme',t);}}catch(e){}})();`;

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={`${interTight.variable} ${jetbrainsMono.variable}`}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body>
        {children}
      </body>
    </html>
  );
}
