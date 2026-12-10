// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import React, { useEffect, useId, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowRight, Download } from 'lucide-react';
import { NETWORKS, NETWORK_IDS, type NetworkId } from '@/lib/networks';
import { LookupError, fetchWasm, formatBytes, lookupContract, normalizeId, type WasmDetails } from '@/lib/soroban';
import { diffSpecs, type SpecChange } from '@/lib/diff';
import { ease } from '@/lib/motion';
import CommandLine from '../CommandLine';
import { Panel } from '../contract/SidePanels';
import { Notice } from '../contract/States';

const HASH = /^[0-9a-f]{64}$/i;
const CONTRACT = /^C[A-Z2-7]{55}$/;

interface Side {
  input: string;
  contractId: string | null;
  wasm: WasmDetails;
}

type State =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; a: Side; b: Side; changes: SpecChange[] };

function validate(v: string): string | null {
  const s = v.trim();
  if (!s) return 'Enter a contract ID or a WASM hash.';
  if (HASH.test(s) || CONTRACT.test(s.toUpperCase())) return null;
  return 'Use a contract ID (C…, 56 characters) or a WASM hash (64 hex characters).';
}

async function resolve(network: NetworkId, raw: string): Promise<Side> {
  const v = raw.trim();
  if (HASH.test(v)) {
    const wasm = await fetchWasm(network, v);
    if (!wasm.code) throw new Error(`No WASM with hash ${v.slice(0, 12)}… on ${NETWORKS[network].label.toLowerCase()}. It was never uploaded there, or it is archived.`);
    return { input: v, contractId: null, wasm };
  }
  const info = await lookupContract(network, normalizeId(v));
  if (info.executable.kind !== 'wasm') throw new Error(`${normalizeId(v).slice(0, 8)}… is a Stellar asset contract. It is built in and has no spec to compare.`);
  const { kind: _kind, ...wasm } = info.executable;
  return { input: info.contractId, contractId: info.contractId, wasm };
}

export default function DiffView({ initialNetwork, initialA, initialB }: { initialNetwork: NetworkId; initialA: string; initialB: string }) {
  const router = useRouter();
  const [network, setNetwork] = useState<NetworkId>(initialNetwork);
  const [a, setA] = useState(initialA);
  const [b, setB] = useState(initialB);
  const [problems, setProblems] = useState<{ a?: string; b?: string }>({});
  const [state, setState] = useState<State>({ status: 'idle' });
  const idA = useId();
  const idB = useId();

  const run = async (net: NetworkId, va: string, vb: string) => {
    setState({ status: 'loading' });
    try {
      const [sa, sb] = await Promise.all([resolve(net, va), resolve(net, vb)]);
      if (!sa.wasm.spec || !sb.wasm.spec) {
        setState({ status: 'error', message: `${!sa.wasm.spec ? 'The current version' : 'The candidate'} has no readable contract spec, so there is nothing to compare.` });
        return;
      }
      setState({ status: 'ready', a: sa, b: sb, changes: diffSpecs(sa.wasm.spec, sb.wasm.spec) });
    } catch (e) {
      setState({ status: 'error', message: e instanceof LookupError || e instanceof Error ? e.message : String(e) });
    }
  };

  useEffect(() => {
    if (initialA && initialB && !validate(initialA) && !validate(initialB)) run(initialNetwork, initialA, initialB);
    // Run once for a shared link; later runs come from the form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const pa = validate(a);
    const pb = validate(b);
    setProblems({ a: pa ?? undefined, b: pb ?? undefined });
    if (pa || pb) return;
    router.replace(`/diff?network=${network}&a=${encodeURIComponent(a.trim())}&b=${encodeURIComponent(b.trim())}`, { scroll: false });
    run(network, a, b);
  };

  const field = (id: string, label: string, hint: string, value: string, set: (v: string) => void, problem?: string) => (
    <div className="min-w-0 flex-1">
      <label htmlFor={id} className="block text-sm text-fg mb-1">
        {label}
      </label>
      <input
        id={id}
        value={value}
        onChange={(e) => set(e.target.value)}
        spellCheck={false}
        autoComplete="off"
        placeholder={hint}
        aria-invalid={!!problem}
        className={`w-full h-10 rounded-md border bg-bg px-2.5 font-mono text-base sm:text-[13px] text-fg placeholder:text-fg-muted outline-none focus:border-accent ${
          problem ? 'border-err' : 'border-line-strong'
        }`}
      />
      {problem && <p className="mt-1 text-xs text-err">{problem}</p>}
    </div>
  );

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-10 sm:py-14">
      <p className="font-mono text-xs text-fg-muted mb-3">upgrade safety</p>
      <h1 className="text-2xl sm:text-4xl font-semibold tracking-tight mb-3">Compare two contract versions</h1>
      <p className="text-fg-secondary max-w-2xl mb-8">
        Diff the interface of the version on chain against the one you are about to ship: functions, types, error codes and
        events, each marked breaking or compatible for callers and integrators.
      </p>

      <form onSubmit={submit} className="rounded-xl border border-line bg-bg-elevated p-4 sm:p-5 mb-8 flex flex-col gap-4" noValidate>
        <div role="radiogroup" aria-label="Network" className="flex w-fit rounded-lg bg-surface p-0.5">
          {NETWORK_IDS.map((n) => (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={n === network}
              onClick={() => setNetwork(n)}
              className={`h-8 px-3 rounded-md font-mono text-xs ${n === network ? 'bg-bg-elevated border border-line-strong text-fg' : 'text-fg-muted hover:text-fg-secondary'}`}
            >
              {NETWORKS[n].label.toLowerCase()}
            </button>
          ))}
        </div>
        <div className="flex flex-col md:flex-row gap-4 md:items-start">
          {field(idA, 'Current version', 'Contract ID or WASM hash', a, setA, problems.a)}
          <ArrowRight size={16} className="hidden md:block mt-10 text-fg-muted shrink-0" aria-hidden="true" />
          {field(idB, 'Candidate version', 'Contract ID or WASM hash', b, setB, problems.b)}
        </div>
        <div>
          <button type="submit" className="h-10 px-4 rounded-lg bg-accent text-accent-fg text-sm font-semibold hover:brightness-110">
            Compare specs
          </button>
        </div>
      </form>

      <AnimatePresence mode="wait" initial={false}>
        {state.status === 'loading' && (
          <motion.div key="loading" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} aria-busy="true">
            <span className="sr-only">Fetching both versions…</span>
            <div className="flex flex-col gap-3">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="skeleton h-14" />
              ))}
            </div>
          </motion.div>
        )}
        {state.status === 'error' && (
          <motion.div key="error" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} role="alert">
            <Notice tone="err" title="Could not compare">
              {state.message}
            </Notice>
          </motion.div>
        )}
        {state.status === 'ready' && (
          <motion.div
            key={`ready-${state.a.wasm.hash}-${state.b.wasm.hash}`}
            initial={{ opacity: 0, transform: 'translateY(8px)' }}
            animate={{ opacity: 1, transform: 'translateY(0px)' }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.4, ease: ease.out }}
          >
            <DiffResult network={network} a={state.a} b={state.b} changes={state.changes} />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function SideCard({ title, side, network }: { title: string; side: Side; network: NetworkId }) {
  const w = side.wasm;
  const sdk = w.meta.find((m) => m.key === 'rssdkver')?.val.split('#')[0];
  return (
    <div className="rounded-xl border border-line bg-bg-elevated p-4 min-w-0">
      <p className="font-mono text-[11px] text-fg-muted mb-2">{title}</p>
      {side.contractId && (
        <Link href={`/contract/${network}/${side.contractId}`} className="block font-mono text-[12px] text-fg underline decoration-dotted underline-offset-2 break-all mb-1">
          {side.contractId}
        </Link>
      )}
      <p className="font-mono text-[12px] text-fg-secondary break-all">wasm {w.hash}</p>
      <p className="mt-2 text-xs text-fg-muted">
        {w.code ? formatBytes(w.code.size) : 'size unknown'} · {w.spec?.functions.length ?? 0} functions
        {w.protocol ? ` · protocol ${w.protocol.protocol}` : ''}
        {sdk ? ` · soroban-sdk ${sdk}` : ''}
      </p>
    </div>
  );
}

const AREA_LABEL: Record<SpecChange['area'], string> = { function: 'fn', type: 'type', error: 'error', event: 'event' };

function DiffResult({ network, a, b, changes }: { network: NetworkId; a: Side; b: Side; changes: SpecChange[] }) {
  const [tx, setTx] = useState('');
  const txId = useId();
  const same = a.wasm.hash === b.wasm.hash;
  const breaking = changes.filter((c) => c.severity === 'breaking').length;
  const compatible = changes.length - breaking;
  const file = `${b.wasm.hash.slice(0, 12)}.wasm`;
  const txOk = /^[0-9a-f]{64}$/i.test(tx.trim());

  const download = () => {
    if (!b.wasm.code) return;
    const url = URL.createObjectURL(new Blob([b.wasm.code.bytes as BlobPart], { type: 'application/wasm' }));
    const el = document.createElement('a');
    el.href = url;
    el.download = file;
    document.body.appendChild(el);
    el.click();
    el.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="grid gap-4 md:grid-cols-2">
        <SideCard title="current" side={a} network={network} />
        <SideCard title="candidate" side={b} network={network} />
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] items-start">
        <Panel
          title="Interface changes"
          aside={
            same ? (
              <span className="text-ok">identical wasm</span>
            ) : (
              <span>
                <span className={breaking ? 'text-err' : 'text-ok'}>{breaking} breaking</span>
                <span className="text-fg-muted"> · {compatible} compatible</span>
              </span>
            )
          }
        >
          {same ? (
            <p className="px-4 py-8 text-sm text-fg-secondary text-center">Both sides run the same WASM hash. Nothing changed.</p>
          ) : changes.length === 0 ? (
            <p className="px-4 py-8 text-sm text-fg-secondary text-center">
              The WASM differs but the interface is identical. Behaviour may still differ; replay a transaction to check it.
            </p>
          ) : (
            <ul className="divide-y divide-line">
              {changes.map((c, i) => (
                <motion.li
                  key={`${c.area}-${c.name}-${i}`}
                  className="px-4 py-3 min-w-0"
                  initial={{ opacity: 0, transform: 'translateY(6px)' }}
                  animate={{ opacity: 1, transform: 'translateY(0px)' }}
                  transition={{ duration: 0.3, ease: ease.out, delay: Math.min(i, 12) * 0.025 }}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1.5 h-5 px-1.5 rounded font-mono text-[11px] ${
                        c.severity === 'breaking' ? 'bg-err-dim text-err' : 'bg-ok-dim text-ok'
                      }`}
                    >
                      {c.severity}
                    </span>
                    <span className="font-mono text-[11px] text-fg-muted">
                      {AREA_LABEL[c.area]} · {c.kind}
                    </span>
                    <span className="font-mono text-[13px] text-fg font-semibold break-all">{c.name}</span>
                  </div>
                  <ul className="mt-1.5 flex flex-col gap-0.5 font-mono text-[12px] text-fg-secondary">
                    {c.details.map((d, j) => (
                      <li key={j} className="break-words">
                        {d}
                      </li>
                    ))}
                  </ul>
                </motion.li>
              ))}
            </ul>
          )}
          <p className="px-4 py-3 border-t border-line text-xs text-fg-muted">
            Compares the contract spec only. Storage layout and behaviour changes are not visible in a spec; replay real
            transactions against the candidate to catch those.
          </p>
        </Panel>

        <Panel title="Test behaviour" aside={<span className="text-fg-muted">erst CLI</span>}>
          <div className="px-4 py-4 flex flex-col gap-3">
            <p className="text-sm text-fg">Replay a real transaction with the candidate code</p>
            <p className="text-xs text-fg-secondary">
              Pick a transaction that called the current version, then run it again with the candidate WASM swapped in.
            </p>
            {b.wasm.code && (
              <button
                type="button"
                onClick={download}
                className="inline-flex w-fit items-center gap-2 h-9 px-3 rounded-md border border-line-strong bg-surface text-sm text-fg hover:bg-surface-hover"
              >
                <Download size={14} /> Download candidate WASM
              </button>
            )}
            <label htmlFor={txId} className="sr-only">
              Transaction hash to replay
            </label>
            <input
              id={txId}
              value={tx}
              onChange={(e) => setTx(e.target.value)}
              placeholder="Transaction hash (64 hex characters)"
              spellCheck={false}
              className="w-full h-9 rounded-md border border-line-strong bg-bg px-2.5 font-mono text-base sm:text-[12px] text-fg placeholder:text-fg-muted outline-none focus:border-accent"
            />
            <CommandLine
              command={`erst simulate-upgrade ${txOk ? tx.trim().toLowerCase() : '<tx-hash>'} --new-wasm ${file} --network ${network}`}
              label="simulate-upgrade command"
            />
          </div>
        </Panel>
      </div>
    </div>
  );
}
