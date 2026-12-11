// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import Link from 'next/link';
import { NETWORKS, isNetworkId } from '@/lib/networks';
import TxView from '@/components/tx/TxView';

type Params = Promise<{ network: string; hash: string }>;

export async function generateMetadata({ params }: { params: Params }) {
  const { network, hash } = await params;
  if (!isNetworkId(network)) return {};
  return {
    title: `Transaction ${hash.slice(0, 8)}… on ${NETWORKS[network].label.toLowerCase()} · Erstt explorer`,
    description: `Result, contract calls, host error and call tree of transaction ${hash}.`,
  };
}

export default async function TxPage({ params }: { params: Params }) {
  const { network, hash } = await params;
  if (!isNetworkId(network)) {
    return (
      <div className="max-w-2xl mx-auto px-4 sm:px-6 py-20">
        <p className="font-mono text-xs text-warn mb-3">unknown network</p>
        <h1 className="text-2xl font-semibold mb-6">Transactions can be decoded on testnet or mainnet</h1>
        <div className="flex flex-wrap gap-3">
          <Link href={`/tx/testnet/${hash}`} className="inline-flex items-center h-10 px-4 rounded-lg bg-accent text-accent-fg text-sm font-semibold">
            Look on testnet
          </Link>
          <Link href={`/tx/mainnet/${hash}`} className="inline-flex items-center h-10 px-4 rounded-lg border border-line-strong bg-surface text-sm text-fg">
            Look on mainnet
          </Link>
        </div>
      </div>
    );
  }
  return <TxView network={network} hash={decodeURIComponent(hash)} />;
}
