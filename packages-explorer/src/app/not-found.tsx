// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 py-24 text-center">
      <p className="font-mono text-xs text-fg-muted mb-3">404</p>
      <h1 className="text-2xl font-semibold mb-3">This page does not exist</h1>
      <p className="text-fg-secondary mb-8">
        Contract pages live at <span className="font-mono text-fg">/contract/testnet/&lt;id&gt;</span> or{' '}
        <span className="font-mono text-fg">/contract/mainnet/&lt;id&gt;</span>.
      </p>
      <Link
        href="/"
        className="inline-flex items-center h-10 px-4 rounded-lg bg-accent text-accent-fg text-sm font-semibold hover:brightness-110"
      >
        Go to contract lookup
      </Link>
    </div>
  );
}
