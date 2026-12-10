// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import Link from 'next/link';
import HomeHero from '@/components/home/HomeHero';
import RecentLookups from '@/components/home/RecentLookups';
import RpcSettings from '@/components/RpcSettings';
import { WatchlistSummary } from '@/components/watchlist/Watchlist';

const TOOLS = [
  {
    href: '/tx',
    name: 'Decode a failure',
    body: 'Error(Contract, #3) becomes the error’s name and doc comment; host errors get a plain explanation and a likely cause.',
  },
  {
    href: '/',
    name: 'Contract health',
    body: 'Archive countdowns, protocol compatibility, who can upgrade it and how old its toolchain is, on every contract page.',
  },
  {
    href: '/diff',
    name: 'Compare versions',
    body: 'Diff two versions before an upgrade. Removed functions, changed signatures and renumbered error codes are flagged as breaking.',
  },
  {
    href: '/publish',
    name: 'Verified builds',
    body: 'Link the deployed WASM to the GitHub Actions run that built it (SEP-55), and check any contract’s attestation.',
  },
  {
    href: '/watchlist',
    name: 'Watchlist',
    body: 'Pin the contracts you depend on and see which ones are close to archiving or have changed.',
  },
];

// What the explorer reads, in the order it reads it. Every row is a real
// request or a real WASM section, not a feature claim.
const SIGNAL_PATH = [
  {
    source: 'getTransaction',
    gives: 'Result codes, the contract call, diagnostic events (host errors and call tree), fees and resources',
  },
  {
    source: 'getLedgerEntries · contract instance',
    gives: 'Executable (WASM hash or built-in asset contract), instance storage, TTL',
  },
  {
    source: 'getLedgerEntries · contract code',
    gives: 'The deployed WASM bytes, their size and TTL',
  },
  {
    source: 'wasm · contractspecv0',
    gives: 'Functions with typed inputs and outputs, structs, enums, unions, error codes, events',
  },
  {
    source: 'wasm · contractmetav0',
    gives: 'soroban-sdk and Rust versions, plus any metadata the author embedded',
  },
  {
    source: 'wasm · contractenvmetav0',
    gives: 'The protocol version the contract was built for',
  },
  {
    source: 'api.github.com · attestations',
    gives: 'SEP-55 build provenance for the WASM hash: repository, commit, workflow and run',
  },
];

export default function ExplorerHome() {
  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6">
      <section className="pt-14 sm:pt-20 pb-12">
        <HomeHero />
      </section>

      <div className="max-w-3xl mx-auto flex flex-col gap-12 pb-20">
        <WatchlistSummary />
        <RecentLookups />

        <section aria-labelledby="tools-heading">
          <h2 id="tools-heading" className="sr-only">
            Tools
          </h2>
          <ul className="rounded-xl border border-line bg-bg-elevated divide-y divide-line overflow-hidden">
            {TOOLS.map((t) => (
              <li key={t.name}>
                <Link href={t.href} className="grid sm:grid-cols-[11rem_minmax(0,1fr)] gap-1 sm:gap-4 px-4 py-3 hover:bg-surface transition-colors">
                  <span className="text-sm font-medium text-fg">{t.name}</span>
                  <span className="text-sm text-fg-secondary">{t.body}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="reads-heading">
          <h2 id="reads-heading" className="text-xl font-semibold tracking-tight mb-2">
            What the explorer reads
          </h2>
          <p className="text-fg-secondary mb-5 leading-relaxed">
            Everything here comes from public data fetched by your browser: ledger state from Soroban RPC, and build
            attestations from GitHub&apos;s public API. There is no indexer and no database behind it, so nothing is ranked,
            cached or curated.
          </p>
          <div className="rounded-xl border border-line bg-bg-elevated overflow-hidden">
            <div className="hidden sm:grid grid-cols-[17rem_minmax(0,1fr)] gap-4 h-9 items-center px-4 border-b border-line bg-surface font-mono text-[11px] text-fg-muted">
              <span>source</span>
              <span>what you get</span>
            </div>
            <ol className="divide-y divide-line">
              {SIGNAL_PATH.map((row, i) => (
                <li key={row.source} className="grid sm:grid-cols-[17rem_minmax(0,1fr)] gap-1 sm:gap-4 px-4 py-3">
                  <span className="font-mono text-[12px] text-fg">
                    <span className="text-fg-muted mr-2">{String(i + 1).padStart(2, '0')}</span>
                    {row.source}
                  </span>
                  <span className="text-sm text-fg-secondary">{row.gives}</span>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section aria-labelledby="debug-heading" className="grid gap-6 sm:grid-cols-2">
          <div>
            <h2 id="debug-heading" className="text-xl font-semibold tracking-tight mb-2">
              Hit an error code?
            </h2>
            <p className="text-fg-secondary leading-relaxed">
              A failed call often ends in <span className="font-mono text-fg">Error(Contract, #3)</span>. Open the
              contract&apos;s errors tab and paste it to get the error name. Each contract page also gives you the exact{' '}
              <span className="font-mono text-fg">erst debug</span> command to replay the transaction locally.
            </p>
          </div>
          <div className="rounded-xl border border-line bg-bg-elevated p-5">
            <p className="font-mono text-xs text-fg-muted mb-2">SEP-55</p>
            <h2 className="text-lg font-semibold tracking-tight mb-2">Verified builds</h2>
            <p className="text-sm text-fg-secondary leading-relaxed mb-4">
              Contract pages check GitHub for a signed attestation that a CI run built the deployed WASM from a given commit.
              It proves where the build came from, not that the code is safe.
            </p>
            <Link href="/publish" className="text-sm text-fg underline underline-offset-4 decoration-line-strong hover:decoration-fg">
              Get your contract verified
            </Link>
          </div>
        </section>

        <details className="group rounded-xl border border-line bg-bg-elevated">
          <summary className="flex items-center justify-between gap-3 cursor-pointer list-none px-4 h-11 text-sm text-fg-secondary hover:text-fg [&::-webkit-details-marker]:hidden">
            <span>RPC endpoints</span>
            <span className="font-mono text-xs text-fg-muted group-open:hidden">change</span>
            <span className="font-mono text-xs text-fg-muted hidden group-open:inline">close</span>
          </summary>
          <div className="px-4 pb-4 pt-1 border-t border-line">
            <p className="text-sm text-fg-secondary my-3">
              Testnet uses the Stellar Development Foundation endpoint and mainnet uses a public community endpoint by
              default. Use your own if one is slow or rate limited.
            </p>
            <RpcSettings />
          </div>
        </details>
      </div>
    </div>
  );
}
