// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import Link from 'next/link';
import { NETWORKS, isNetworkId } from '@/lib/networks';
import ContractView from '@/components/contract/ContractView';

type Params = Promise<{ network: string; id: string }>;

export async function generateMetadata({ params }: { params: Params }) {
  const { network, id } = await params;
  if (!isNetworkId(network)) return {};
  const short = id.length > 14 ? `${id.slice(0, 6)}…${id.slice(-6)}` : id;
  return {
    title: `${short} on ${NETWORKS[network].label.toLowerCase()} · Erstt explorer`,
    description: `Functions, types, error codes, events and storage of Soroban contract ${id} on ${NETWORKS[network].label.toLowerCase()}.`,
  };
}

export default async function ContractPage({ params }: { params: Params }) {
  const { network, id } = await params;
  if (!isNetworkId(network)) return <UnknownNetwork network={network} id={id} />;
  // Data is read in the browser from public RPC, so the page itself stays static.
  return <ContractView network={network} id={decodeURIComponent(id)} />;
}

function UnknownNetwork({ network, id }: { network: string; id: string }) {
  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 py-20">
      <p className="font-mono text-xs text-warn mb-3">unknown network</p>
      <h1 className="text-2xl font-semibold mb-3 break-words">
        The explorer doesn&apos;t read &ldquo;{decodeURIComponent(network)}&rdquo;
      </h1>
      <p className="text-fg-secondary mb-8">Contracts can be looked up on testnet or mainnet.</p>
      <div className="flex flex-wrap gap-3">
        <Link
          href={`/contract/testnet/${id}`}
          className="inline-flex items-center h-10 px-4 rounded-lg bg-accent text-accent-fg text-sm font-semibold hover:brightness-110"
        >
          Look on testnet
        </Link>
        <Link
          href={`/contract/mainnet/${id}`}
          className="inline-flex items-center h-10 px-4 rounded-lg border border-line-strong bg-surface text-sm text-fg hover:bg-surface-hover"
        >
          Look on mainnet
        </Link>
      </div>
    </div>
  );
}
