// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import React from 'react';
import Link from 'next/link';
import { RotateCw } from 'lucide-react';
import { NETWORKS, type NetworkId } from '@/lib/networks';
import type { LookupError } from '@/lib/soroban';
import RpcSettings from '../RpcSettings';

function Bar({ w, h = 'h-3' }: { w: string; h?: string }) {
  return <div className={`skeleton ${h}`} style={{ width: w }} />;
}

export function ContractSkeleton() {
  return (
    <div aria-busy="true" aria-live="polite">
      <span className="sr-only">Reading the contract from Soroban RPC…</span>
      <div className="flex flex-col gap-3 mb-8">
        <Bar w="9rem" />
        <Bar w="min(100%, 34rem)" h="h-6" />
        <div className="flex gap-2">
          <Bar w="6rem" h="h-5" />
          <Bar w="8rem" h="h-5" />
        </div>
      </div>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="rounded-xl border border-line bg-bg-elevated overflow-hidden">
          <div className="h-11 border-b border-line bg-surface" />
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="px-4 py-4 border-b border-line last:border-b-0 flex flex-col gap-2">
              <Bar w={`${55 - i * 6}%`} />
              <Bar w={`${30 + i * 5}%`} h="h-2.5" />
            </div>
          ))}
        </div>
        <div className="rounded-xl border border-line bg-bg-elevated overflow-hidden">
          <div className="h-9 border-b border-line bg-surface" />
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="px-4 py-2.5 grid grid-cols-[6rem_1fr] gap-3">
              <Bar w="70%" h="h-2.5" />
              <Bar w={`${50 + ((i * 17) % 40)}%`} h="h-2.5" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function LookupFailure({
  error,
  network,
  contractId,
  onRetry,
}: {
  error: LookupError;
  network: NetworkId;
  contractId: string;
  onRetry: () => void;
}) {
  const other: NetworkId = network === 'testnet' ? 'mainnet' : 'testnet';
  const tone = error.kind === 'not-found' || error.kind === 'invalid-id' ? 'warn' : 'err';

  return (
    <div className="rounded-xl border border-line bg-bg-elevated overflow-hidden" role="alert">
      <div className="flex items-center gap-2 h-9 px-4 border-b border-line bg-surface font-mono text-[11px]">
        <span className={`status-dot ${tone === 'warn' ? 'text-warn' : 'text-err'}`} aria-hidden="true" />
        <span className={tone === 'warn' ? 'text-warn' : 'text-err'}>
          {error.kind === 'invalid-id' && 'invalid contract ID'}
          {error.kind === 'not-found' && 'not found'}
          {error.kind === 'rpc' && 'rpc error'}
          {error.kind === 'wrong-network' && 'network mismatch'}
        </span>
      </div>
      <div className="px-4 sm:px-6 py-6 flex flex-col gap-4 max-w-2xl">
        <h2 className="text-lg font-semibold text-fg">{error.message}</h2>
        {error.detail && <p className="font-mono text-xs text-fg-muted break-all">{error.detail}</p>}

        {error.kind === 'not-found' && (
          <>
            <p className="text-sm text-fg-secondary">Common reasons:</p>
            <ul className="list-disc pl-5 text-sm text-fg-secondary space-y-1.5">
              <li>The contract was deployed to {NETWORKS[other].label.toLowerCase()}, not {NETWORKS[network].label.toLowerCase()}.</li>
              <li>Testnet was reset since the contract was deployed. Resets remove every testnet contract.</li>
              <li>
                It is the asset contract of a classic asset that nobody has deployed yet. Payments in that asset still emit
                events under this ID, but there is no instance to read until someone deploys it.
              </li>
              <li>The instance was archived long enough ago to be evicted from live state.</li>
            </ul>
            <div className="flex flex-wrap gap-2 pt-1">
              <Link
                href={`/contract/${other}/${contractId}`}
                className="inline-flex items-center h-9 px-3 rounded-md bg-accent text-accent-fg text-sm font-semibold hover:brightness-110"
              >
                Look on {NETWORKS[other].label.toLowerCase()}
              </Link>
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex items-center gap-2 h-9 px-3 rounded-md border border-line-strong bg-surface text-sm text-fg hover:bg-surface-hover"
              >
                <RotateCw size={14} /> Check again
              </button>
            </div>
          </>
        )}

        {error.kind === 'invalid-id' && (
          <p className="text-sm text-fg-secondary">Fix the ID in the search box above and look it up again.</p>
        )}

        {(error.kind === 'rpc' || error.kind === 'wrong-network') && (
          <>
            <p className="text-sm text-fg-secondary">
              {error.kind === 'rpc'
                ? 'The public endpoint may be busy or briefly down. Try again, or point the explorer at another Soroban RPC endpoint.'
                : `Point the ${NETWORKS[network].label.toLowerCase()} endpoint at a ${NETWORKS[network].label.toLowerCase()} RPC server, or reset it to the default.`}
            </p>
            <div>
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex items-center gap-2 h-9 px-3 rounded-md bg-accent text-accent-fg text-sm font-semibold hover:brightness-110"
              >
                <RotateCw size={14} /> Try again
              </button>
            </div>
            <div className="mt-2 rounded-lg border border-line bg-bg p-4">
              <RpcSettings only={network} onSaved={onRetry} />
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export function Notice({ tone, title, children }: { tone: 'warn' | 'info' | 'err'; title: string; children: React.ReactNode }) {
  const color = tone === 'warn' ? 'text-warn' : tone === 'err' ? 'text-err' : 'text-info';
  const bg = tone === 'warn' ? 'bg-warn-dim' : tone === 'err' ? 'bg-err-dim' : 'bg-info-dim';
  return (
    <div className={`rounded-lg border border-line ${bg} px-4 py-3 text-sm`}>
      <p className={`flex items-center gap-2 font-medium ${color}`}>
        <span className="status-dot" aria-hidden="true" />
        {title}
      </p>
      <div className="mt-1 text-fg-secondary leading-relaxed">{children}</div>
    </div>
  );
}
