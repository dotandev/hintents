// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import React, { useEffect, useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Search } from 'lucide-react';
import { motion } from 'motion/react';
import { NETWORKS, NETWORK_IDS, type NetworkId } from '@/lib/networks';
import { describeIdProblem, normalizeId } from '@/lib/soroban';

/**
 * Contract ID or transaction hash input plus a testnet / mainnet switch.
 * A C… ID opens /contract/[network]/[id], a 64-hex hash opens
 * /tx/[network]/[hash]; other mistakes (an account address, a short ID) are
 * explained inline before any request is made.
 */
export default function ContractSearch({
  initialId = '',
  initialNetwork = 'testnet',
  size = 'hero',
  autoFocus = false,
}: {
  initialId?: string;
  initialNetwork?: NetworkId;
  size?: 'hero' | 'compact';
  autoFocus?: boolean;
}) {
  const router = useRouter();
  const [value, setValue] = useState(initialId);
  const [network, setNetwork] = useState<NetworkId>(initialNetwork);
  const [problem, setProblem] = useState<string | null>(null);
  const errorId = useId();
  const inputId = useId();

  useEffect(() => {
    setValue(initialId);
    setNetwork(initialNetwork);
    setProblem(null);
  }, [initialId, initialNetwork]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = value.trim();
    if (/^[0-9a-f]{64}$/i.test(trimmed)) {
      setProblem(null);
      router.push(`/tx/${network}/${trimmed.toLowerCase()}`);
      return;
    }
    const issue = describeIdProblem(value);
    if (issue) {
      setProblem(issue);
      return;
    }
    setProblem(null);
    router.push(`/contract/${network}/${normalizeId(value)}`);
  };

  const hero = size === 'hero';

  return (
    <form onSubmit={submit} className="w-full" noValidate>
      <div
        className={`flex flex-col sm:flex-row gap-2 rounded-xl border bg-bg-elevated p-1.5 transition-colors ${
          problem ? 'border-err' : 'border-line-strong focus-within:border-accent'
        } ${hero ? 'shadow-panel' : ''}`}
      >
        <div role="radiogroup" aria-label="Network" className="flex shrink-0 rounded-lg bg-surface p-0.5">
          {NETWORK_IDS.map((n) => {
            const active = n === network;
            return (
              <button
                key={n}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => setNetwork(n)}
                className={`relative flex-1 sm:flex-none px-3 ${hero ? 'h-10' : 'h-9'} rounded-md font-mono text-xs transition-colors ${
                  active ? 'text-fg' : 'text-fg-muted hover:text-fg-secondary'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId={`net-${size}`}
                    className="absolute inset-0 rounded-md border border-line-strong bg-bg-elevated"
                    transition={{ type: 'spring', bounce: 0.15, duration: 0.35 }}
                  />
                )}
                <span className="relative">{NETWORKS[n].label.toLowerCase()}</span>
              </button>
            );
          })}
        </div>

        <div className="relative flex-1 min-w-0">
          <label htmlFor={inputId} className="sr-only">
            Contract ID or transaction hash
          </label>
          <Search
            size={16}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-fg-muted"
            aria-hidden="true"
          />
          <input
            id={inputId}
            type="text"
            inputMode="text"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            autoFocus={autoFocus}
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              if (problem) setProblem(null);
            }}
            placeholder="Contract ID (C…) or transaction hash"
            aria-invalid={!!problem}
            aria-describedby={problem ? errorId : undefined}
            className={`w-full ${hero ? 'h-10' : 'h-9'} bg-transparent pl-9 pr-2 font-mono text-base sm:text-sm text-fg placeholder:text-fg-muted outline-none focus-visible:outline-none`}
          />
        </div>

        <button
          type="submit"
          className={`shrink-0 ${hero ? 'h-10' : 'h-9'} px-4 rounded-lg bg-accent text-accent-fg text-sm font-semibold hover:brightness-110 active:scale-[0.98] transition-[filter,transform]`}
        >
          Look up
        </button>
      </div>
      <p
        id={errorId}
        role={problem ? 'alert' : undefined}
        className={`mt-2 text-sm text-err text-left ${problem ? '' : 'hidden'}`}
      >
        {problem}
      </p>
    </form>
  );
}
