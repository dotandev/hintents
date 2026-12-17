// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import React, { useCallback, useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import Link from 'next/link';
import { GitCompare, RotateCw } from 'lucide-react';
import { NETWORKS, type NetworkId } from '@/lib/networks';
import { LookupError, lookupContract, type ContractInfo } from '@/lib/soroban';
import { pushRecent } from '@/lib/recent';
import { sacAssetLabel } from '@/lib/format';
import { ease } from '@/lib/motion';
import ContractSearch from '../ContractSearch';
import CopyButton from '../CopyButton';
import PinButton from '../PinButton';
import HealthPanel from './HealthPanel';
import SourcePanel from './SourcePanel';
import { ContractSkeleton, LookupFailure, Notice } from './States';
import { DebugPanel, OverviewPanel, Panel } from './SidePanels';
import { ErrorsPanel, EventsPanel, FunctionsPanel, StoragePanel, TypesPanel } from './SpecPanels';

type State =
  | { status: 'loading' }
  | { status: 'ready'; info: ContractInfo }
  | { status: 'error'; error: LookupError };

type TabId = 'functions' | 'types' | 'errors' | 'events' | 'storage' | 'interface';

const reveal = {
  initial: { opacity: 0, transform: 'translateY(8px)' },
  animate: { opacity: 1, transform: 'translateY(0px)' },
  exit: { opacity: 0 },
  transition: { duration: 0.4, ease: ease.out },
};

export default function ContractView({ network, id }: { network: NetworkId; id: string }) {
  const [state, setState] = useState<State>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });
    lookupContract(network, id)
      .then((info) => {
        if (cancelled) return;
        setState({ status: 'ready', info });
        const ex = info.executable;
        pushRecent({
          id: info.contractId,
          network,
          summary:
            ex.kind === 'stellar-asset'
              ? `Asset contract${sacAssetLabel(info.instance.storage) ? ` · ${sacAssetLabel(info.instance.storage)}` : ''}`
              : ex.spec
                ? `WASM · ${ex.spec.functions.length} functions`
                : 'WASM',
        });
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        const error =
          e instanceof LookupError
            ? e
            : new LookupError('rpc', 'Something went wrong while decoding the response.', e instanceof Error ? e.message : String(e));
        setState({ status: 'error', error });
      });
    return () => {
      cancelled = true;
    };
  }, [network, id, attempt]);

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 sm:py-8">
      <div className="mb-8 max-w-3xl">
        <ContractSearch size="compact" initialId={id} initialNetwork={network} />
      </div>

      <AnimatePresence mode="wait" initial={false}>
        {state.status === 'loading' && (
          <motion.div key="loading" {...reveal}>
            <ContractSkeleton />
          </motion.div>
        )}
        {state.status === 'error' && (
          <motion.div key={`error-${attempt}`} {...reveal}>
            <LookupFailure error={state.error} network={network} contractId={id} onRetry={retry} />
          </motion.div>
        )}
        {state.status === 'ready' && (
          <motion.div key="ready" {...reveal}>
            <ContractResult info={state.info} onRefresh={retry} />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

const SAC_FUNCTIONS = [
  'allowance',
  'approve',
  'balance',
  'transfer',
  'transfer_from',
  'burn',
  'burn_from',
  'decimals',
  'name',
  'symbol',
  'admin',
  'set_admin',
  'authorized',
  'set_authorized',
  'mint',
  'clawback',
];

function ContractResult({ info, onRefresh }: { info: ContractInfo; onRefresh: () => void }) {
  const ex = info.executable;
  const spec = ex.kind === 'wasm' ? ex.spec : null;

  const tabs: { id: TabId; label: string; count?: number }[] =
    ex.kind === 'stellar-asset'
      ? [
          { id: 'interface', label: 'Interface' },
          { id: 'storage', label: 'Storage', count: info.instance.storage.length },
        ]
      : [
          { id: 'functions', label: 'Functions', count: spec?.functions.length },
          { id: 'types', label: 'Types', count: spec?.types.length },
          { id: 'errors', label: 'Errors', count: spec?.errors.reduce((n, e) => n + e.cases.length, 0) },
          { id: 'events', label: 'Events', count: spec?.events.length },
          { id: 'storage', label: 'Storage', count: info.instance.storage.length },
        ];

  const [tab, setTab] = useState<TabId>(tabs[0].id);

  const jumpToType = (name: string) => {
    if (!spec) return;
    const target: TabId = spec.errors.some((e) => e.name === name) ? 'errors' : 'types';
    setTab(target);
    // The tab panel cross-fades, so the target may take a few frames to mount.
    let tries = 0;
    const find = () => {
      const el = document.getElementById(`type-${name}`);
      if (!el) {
        if (tries++ < 40) requestAnimationFrame(find);
        return;
      }
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
      el.animate?.(
        [{ backgroundColor: 'var(--accent-dim)' }, { backgroundColor: 'transparent' }],
        { duration: reduce ? 0 : 1200, easing: 'ease-out' },
      );
    };
    requestAnimationFrame(find);
  };

  return (
    <div>
      {/* Header */}
      <div className="mb-6 flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="font-mono text-xs text-fg-muted">
            contract · {NETWORKS[info.network].label.toLowerCase()}
          </p>
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md text-xs text-fg-secondary hover:text-fg hover:bg-surface transition-colors"
          >
            <RotateCw size={13} /> Refresh
          </button>
        </div>
        <div className="flex items-start gap-2 min-w-0">
          <h1 className="font-mono text-base sm:text-xl font-medium text-fg break-all leading-snug">{info.contractId}</h1>
          <CopyButton value={info.contractId} label="contract ID" className="mt-0.5" />
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="inline-flex items-center h-6 px-2 rounded-md border border-line bg-surface font-mono text-fg-secondary">
            {ex.kind === 'wasm' ? 'wasm' : 'stellar asset contract'}
          </span>
          {info.instance.archived ? (
            <span className="inline-flex items-center gap-1.5 h-6 px-2 rounded-md bg-warn-dim text-warn font-mono">
              <span className="status-dot" aria-hidden="true" /> archived
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 h-6 px-2 rounded-md bg-ok-dim text-ok font-mono">
              <span className="status-dot" aria-hidden="true" /> live
            </span>
          )}
          {ex.kind === 'wasm' && ex.protocol && (
            <span className="inline-flex items-center h-6 px-2 rounded-md border border-line font-mono text-fg-secondary">
              protocol {ex.protocol.protocol}
            </span>
          )}
          <span className="inline-flex items-center h-6 px-2 font-mono text-fg-muted break-all">
            via {safeHost(info.rpcUrl)}
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          <PinButton id={info.contractId} network={info.network} label={ex.kind === 'stellar-asset' ? (sacAssetLabel(info.instance.storage) ?? '') : ''} />
          {ex.kind === 'wasm' && (
            <Link
              href={`/diff?network=${info.network}&a=${info.contractId}`}
              className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-line text-xs text-fg-secondary hover:text-fg hover:bg-surface transition-colors"
            >
              <GitCompare size={13} /> Compare with another version
            </Link>
          )}
        </div>
      </div>

      {/* Problems worth knowing before reading the interface */}
      <div className="flex flex-col gap-3 mb-6 empty:hidden">
        {info.instance.archived && (
          <Notice tone="warn" title="This contract instance is archived">
            Its TTL ran out at ledger {info.instance.liveUntilLedger?.toLocaleString('en-US')}. Calls fail until the entry
            is restored with a RestoreFootprint operation (for example <code className="font-mono">stellar contract restore</code>
            ). The data below is the archived state.
          </Notice>
        )}
        {ex.kind === 'wasm' && !ex.code && (
          <Notice tone="warn" title="The WASM code entry is not available">
            RPC returned no code entry for hash <span className="font-mono break-all">{ex.hash}</span>. It has most likely
            been archived and evicted; restore it before calling the contract. The interface can&apos;t be read until then.
          </Notice>
        )}
        {ex.kind === 'wasm' && ex.code?.archived && !info.instance.archived && (
          <Notice tone="warn" title="The WASM code entry is archived">
            The instance is live but its code expired at ledger {ex.code.liveUntilLedger?.toLocaleString('en-US')}. Calls
            fail until the code is restored.
          </Notice>
        )}
        {ex.kind === 'wasm' && ex.code && !ex.spec && !ex.parseError && (
          <Notice tone="info" title="No contract spec in this WASM">
            The binary has no contractspecv0 section, so its functions and types can&apos;t be listed. It was probably built
            without soroban-sdk or had custom sections stripped.
          </Notice>
        )}
        {ex.kind === 'wasm' && ex.parseError && (
          <Notice tone="err" title="The contract spec could not be decoded">
            <span className="font-mono text-xs break-all">{ex.parseError}</span>
          </Notice>
        )}
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] items-start">
        <section className="rounded-xl border border-line bg-bg-elevated overflow-hidden min-w-0">
          <div role="tablist" aria-label="Contract details" className="flex gap-1 p-1.5 border-b border-line bg-surface overflow-x-auto">
            {tabs.map((t) => {
              const active = t.id === tab;
              return (
                <button
                  key={t.id}
                  id={`tab-${t.id}`}
                  role="tab"
                  type="button"
                  aria-selected={active}
                  aria-controls={`panel-${t.id}`}
                  onClick={() => setTab(t.id)}
                  className={`relative shrink-0 h-8 px-3 rounded-md font-mono text-xs transition-colors ${
                    active ? 'text-fg' : 'text-fg-muted hover:text-fg-secondary'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="contract-tab"
                      className="absolute inset-0 rounded-md border border-line-strong bg-bg-elevated"
                      transition={{ type: 'spring', bounce: 0.15, duration: 0.35 }}
                    />
                  )}
                  <span className="relative">
                    {t.label.toLowerCase()}
                    {t.count !== undefined && <span className="ml-1.5 text-fg-muted">{t.count}</span>}
                  </span>
                </button>
              );
            })}
          </div>

          <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={tab}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.15 }}
              >
                {tab === 'functions' && spec && <FunctionsPanel functions={spec.functions} onJump={jumpToType} />}
                {tab === 'types' && spec && <TypesPanel types={spec.types} onJump={jumpToType} />}
                {tab === 'errors' && spec && <ErrorsPanel errors={spec.errors} />}
                {tab === 'events' && spec && <EventsPanel events={spec.events} onJump={jumpToType} />}
                {tab === 'storage' && <StoragePanel storage={info.instance.storage} />}
                {tab === 'interface' && <SacInterface />}
                {!spec && ex.kind === 'wasm' && tab !== 'storage' && (
                  <p className="px-4 py-8 text-sm text-fg-muted text-center">No contract spec to show.</p>
                )}
              </motion.div>
            </AnimatePresence>
          </div>
        </section>

        <aside className="flex flex-col gap-6 min-w-0">
          <HealthPanel info={info} />
          {ex.kind === 'wasm' && ex.code && <SourcePanel meta={ex.meta} wasmHash={ex.hash} />}
          <OverviewPanel info={info} />
          <DebugPanel info={info} />
        </aside>
      </div>
    </div>
  );
}

function SacInterface() {
  return (
    <div className="px-4 py-5 flex flex-col gap-4">
      <p className="text-sm text-fg-secondary leading-relaxed max-w-2xl">
        Stellar asset contracts are built into the protocol, so there is no WASM to read. Each one wraps a classic Stellar
        asset and implements the SEP-41 token interface plus admin functions. Its functions include:
      </p>
      <ul className="flex flex-wrap gap-2">
        {SAC_FUNCTIONS.map((f) => (
          <li key={f} className="h-7 inline-flex items-center px-2 rounded-md border border-line bg-bg font-mono text-xs text-fg">
            {f}
          </li>
        ))}
      </ul>
      <p className="text-xs text-fg-muted">
        This list is the built-in interface, not read from chain.{' '}
        <a
          href="https://developers.stellar.org/docs/tokens/stellar-asset-contract"
          target="_blank"
          rel="noopener noreferrer"
          className="text-fg-secondary underline underline-offset-2 hover:text-fg"
        >
          Read the Stellar asset contract docs
        </a>
      </p>
    </div>
  );
}

function safeHost(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
