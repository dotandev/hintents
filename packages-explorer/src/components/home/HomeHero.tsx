// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import React from 'react';
import Link from 'next/link';
import { motion } from 'motion/react';
import { EXAMPLES, EXAMPLE_TXS } from '@/lib/examples';
import { duration, ease, fadeUp } from '@/lib/motion';
import ContractSearch from '../ContractSearch';

const item = { variants: fadeUp, transition: { duration: duration.base, ease: ease.out } };

export default function HomeHero() {
  return (
    <motion.div
      className="flex flex-col items-center text-center"
      initial="hidden"
      animate="show"
      variants={{ show: { transition: { staggerChildren: 0.07 } } }}
    >
      <motion.p {...item} className="font-mono text-xs text-fg-muted mb-4">
        soroban failure explorer
      </motion.p>
      <motion.h1 {...item} className="text-3xl sm:text-5xl font-semibold tracking-tight mb-4 max-w-3xl text-balance">
        The explorer for when something breaks
      </motion.h1>
      <motion.p {...item} className="text-base sm:text-lg text-fg-secondary mb-8 max-w-2xl text-pretty">
        And for catching it before it ships. Paste a failed transaction hash to see which contract error it hit and why, or a
        contract ID to check its health and archive dates.
      </motion.p>
      <motion.div {...item} className="w-full max-w-3xl">
        <ContractSearch size="hero" />
      </motion.div>
      <motion.div {...item} className="w-full max-w-3xl mt-5 text-left">
        <p className="text-xs text-fg-muted mb-2">Failed transactions (testnet, these age out of RPC history after about a week):</p>
        <ul className="grid gap-2 sm:grid-cols-2 mb-4">
          {EXAMPLE_TXS.map((ex) => (
            <li key={ex.hash}>
              <Link
                href={`/tx/${ex.network}/${ex.hash}`}
                className="group flex items-center justify-between gap-3 rounded-lg border border-line bg-bg-elevated px-3 py-2 hover:border-line-strong hover:bg-surface transition-colors min-w-0"
              >
                <span className="min-w-0">
                  <span className="flex items-center gap-1.5 text-sm text-fg">
                    <span className="status-dot text-err" aria-hidden="true" />
                    {ex.label}
                  </span>
                  <span className="block font-mono text-[11px] text-fg-muted truncate">
                    {ex.hash.slice(0, 10)}…{ex.hash.slice(-6)}
                  </span>
                </span>
                <span className="shrink-0 font-mono text-[11px] text-fg-muted group-hover:text-fg-secondary">{ex.network}</span>
              </Link>
            </li>
          ))}
        </ul>
        <p className="text-xs text-fg-muted mb-2">Contracts:</p>
        <ul className="grid gap-2 sm:grid-cols-2">
          {EXAMPLES.map((ex) => (
            <li key={`${ex.network}-${ex.id}`}>
              <Link
                href={`/contract/${ex.network}/${ex.id}`}
                className="group flex items-center justify-between gap-3 rounded-lg border border-line bg-bg-elevated px-3 py-2 hover:border-line-strong hover:bg-surface transition-colors min-w-0"
              >
                <span className="min-w-0">
                  <span className="block text-sm text-fg">{ex.label}</span>
                  <span className="block font-mono text-[11px] text-fg-muted truncate">
                    {ex.id.slice(0, 10)}…{ex.id.slice(-6)}
                  </span>
                </span>
                <span className="shrink-0 font-mono text-[11px] text-fg-muted group-hover:text-fg-secondary">
                  {ex.network}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </motion.div>
    </motion.div>
  );
}
