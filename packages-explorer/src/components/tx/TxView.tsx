// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { AnimatePresence, motion } from 'motion/react';
import { RotateCw } from 'lucide-react';
import { NETWORKS, type NetworkId } from '@/lib/networks';
import { LookupError, SECONDS_PER_LEDGER, type Json } from '@/lib/soroban';
import { lookupTransaction, type CallNode, type DecodedArg, type TxInfo, type TxLookup } from '@/lib/tx';
import { formatScVal, shorten } from '@/lib/format';
import { ease } from '@/lib/motion';
import { pushRecent } from '@/lib/recent';
import ContractSearch from '../ContractSearch';
import CopyButton from '../CopyButton';
import CommandLine from '../CommandLine';
import { ContractSkeleton, LookupFailure, Notice } from '../contract/States';
import { Panel } from '../contract/SidePanels';
import { TypeSig } from '../contract/SpecPanels';

type State = { status: 'loading' } | { status: 'ready'; data: TxLookup } | { status: 'error'; error: LookupError };

const reveal = {
  initial: { opacity: 0, transform: 'translateY(8px)' },
  animate: { opacity: 1, transform: 'translateY(0px)' },
  exit: { opacity: 0 },
  transition: { duration: 0.4, ease: ease.out },
};

export default function TxView({ network, hash }: { network: NetworkId; hash: string }) {
  const [state, setState] = useState<State>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });
    lookupTransaction(network, hash)
      .then((data) => {
        if (cancelled) return;
        setState({ status: 'ready', data });
        if (data.kind === 'found') {
          const t = data.tx;
          pushRecent({
            id: t.hash,
            network,
            summary: `Transaction · ${t.status === 'FAILED' ? (t.hostError?.label ?? 'failed') : 'success'}`,
          });
        }
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setState({
          status: 'error',
          error:
            e instanceof LookupError
              ? e
              : new LookupError('rpc', 'Something went wrong while decoding the transaction.', e instanceof Error ? e.message : String(e)),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [network, hash, attempt]);

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 sm:py-8">
      <div className="mb-8 max-w-3xl">
        <ContractSearch size="compact" initialId={hash} initialNetwork={network} />
      </div>
      <AnimatePresence mode="wait" initial={false}>
        {state.status === 'loading' && (
          <motion.div key="loading" {...reveal}>
            <ContractSkeleton />
          </motion.div>
        )}
        {state.status === 'error' && (
          <motion.div key={`error-${attempt}`} {...reveal}>
            <LookupFailure error={state.error} network={network} contractId={hash} onRetry={retry} />
          </motion.div>
        )}
        {state.status === 'ready' && state.data.kind === 'not-found' && (
          <motion.div key={`nf-${attempt}`} {...reveal}>
            <TxNotFound data={state.data} hash={hash} onRetry={retry} />
          </motion.div>
        )}
        {state.status === 'ready' && state.data.kind === 'found' && (
          <motion.div key="ready" {...reveal}>
            <TxResult tx={state.data.tx} onRefresh={retry} />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/* ----------------------------------------------------------- not found */

function TxNotFound({ data, hash, onRetry }: { data: Extract<TxLookup, { kind: 'not-found' }>; hash: string; onRetry: () => void }) {
  const days = ((data.latestLedger - data.oldestLedger) * SECONDS_PER_LEDGER) / 86400;
  const since = new Date(data.oldestLedgerCloseTime * 1000).toISOString().slice(0, 16).replace('T', ' ');
  const net = NETWORKS[data.network].label.toLowerCase();
  return (
    <div className="rounded-xl border border-line bg-bg-elevated overflow-hidden" role="alert">
      <div className="flex items-center gap-2 h-9 px-4 border-b border-line bg-surface font-mono text-[11px] text-warn">
        <span className="status-dot" aria-hidden="true" /> not found
      </div>
      <div className="px-4 sm:px-6 py-6 flex flex-col gap-4 max-w-2xl">
        <h2 className="text-lg font-semibold">No transaction with this hash on {net}</h2>
        {data.foundOn && (
          <Notice tone="info" title={`It exists on ${NETWORKS[data.foundOn].label.toLowerCase()}`}>
            The same hash was found on {NETWORKS[data.foundOn].label.toLowerCase()}.{' '}
            <Link href={`/tx/${data.foundOn}/${hash}`} className="text-fg underline underline-offset-2">
              Open it there
            </Link>
          </Notice>
        )}
        <p className="text-sm text-fg-secondary">Common reasons:</p>
        <ul className="list-disc pl-5 text-sm text-fg-secondary space-y-1.5">
          <li>
            It is older than this RPC&apos;s history. The endpoint keeps transactions from ledger{' '}
            <span className="font-mono">{data.oldestLedger.toLocaleString('en-US')}</span> ({since} UTC) onwards, about{' '}
            {Math.round(days)} days. Use an archive RPC or a block explorer for older ones.
          </li>
          <li>It was submitted moments ago and is still pending: RPC only reports it once its ledger closes, a few seconds later.</li>
          <li>It was rejected before reaching a ledger (bad sequence, too low fee); those never get a result on chain.</li>
          <li>It is a WASM hash, not a transaction hash. Use Compare to diff contract code by hash.</li>
        </ul>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-2 h-9 px-3 rounded-md bg-accent text-accent-fg text-sm font-semibold hover:brightness-110"
          >
            <RotateCw size={14} /> Check again
          </button>
          <Link
            href={`/diff?network=${data.network}&a=${hash}`}
            className="inline-flex items-center h-9 px-3 rounded-md border border-line-strong bg-surface text-sm text-fg hover:bg-surface-hover"
          >
            Compare as a WASM hash
          </Link>
        </div>
      </div>
    </div>
  );
}

/* --------------------------------------------------------------- found */

const stroopsToXlm = (n: number) => `${(n / 1e7).toLocaleString('en-US', { maximumFractionDigits: 7 })} XLM`;

export function ScValue({ value, max = 200 }: { value: Json; max?: number }) {
  const text = formatScVal(value);
  return (
    <span className="text-fg break-all" title={text.length > max ? text : undefined}>
      {text.length > max ? `${text.slice(0, max)}…` : text}
    </span>
  );
}

function Args({ args }: { args: DecodedArg[] }) {
  if (args.length === 0) return <span className="text-fg-muted">no arguments</span>;
  return (
    <div className="flex flex-col gap-1">
      {args.map((a, i) => (
        <div key={i} className="min-w-0">
          <span className="text-fg-secondary">{a.name ?? `arg${i}`}</span>
          {a.type !== null && (
            <>
              <span className="text-fg-muted">: </span>
              <TypeSig type={a.type} />
            </>
          )}
          <span className="text-fg-muted"> = </span>
          <ScValue value={a.value} />
        </div>
      ))}
    </div>
  );
}

function TxResult({ tx, onRefresh }: { tx: TxInfo; onRefresh: () => void }) {
  const failed = tx.status === 'FAILED';
  const [allOps, setAllOps] = useState(false);
  // Long classic transactions bury the failing operation; lead with it.
  const collapsed = tx.ops.length > 8 && !allOps;
  const shownOps = collapsed
    ? [...tx.ops.filter((o) => !o.ok), ...tx.ops.filter((o) => o.ok).slice(0, 3)].sort((a, b) => a.index - b.index)
    : tx.ops;
  const net = NETWORKS[tx.network].label.toLowerCase();
  const soroban = tx.ops.some((o) => o.type === 'invoke_host_function');

  return (
    <div>
      <div className="mb-6 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <p className="font-mono text-xs text-fg-muted">transaction · {net}</p>
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md text-xs text-fg-secondary hover:text-fg hover:bg-surface"
          >
            <RotateCw size={13} /> Refresh
          </button>
        </div>
        <div className="flex items-start gap-2 min-w-0">
          <h1 className="font-mono text-sm sm:text-lg font-medium text-fg break-all leading-snug">{tx.hash}</h1>
          <CopyButton value={tx.hash} label="transaction hash" />
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
          <span
            className={`inline-flex items-center gap-1.5 h-6 px-2 rounded-md ${failed ? 'bg-err-dim text-err' : 'bg-ok-dim text-ok'}`}
          >
            <span className="status-dot" aria-hidden="true" /> {failed ? 'failed' : 'success'}
          </span>
          <span className="inline-flex items-center h-6 px-2 rounded-md border border-line text-fg-secondary">
            ledger {tx.ledger.toLocaleString('en-US')}
          </span>
          {tx.createdAt > 0 && (
            <span className="inline-flex items-center h-6 px-2 text-fg-muted">
              {new Date(tx.createdAt * 1000).toISOString().slice(0, 19).replace('T', ' ')} UTC
            </span>
          )}
          {tx.feeBump && <span className="inline-flex items-center h-6 px-2 rounded-md border border-line text-fg-secondary">fee bump</span>}
          {!soroban && <span className="inline-flex items-center h-6 px-2 rounded-md border border-line text-fg-secondary">classic</span>}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] items-start">
        <div className="flex flex-col gap-6 min-w-0">
          <WhatHappened tx={tx} />
          <Panel title={`Operations · ${tx.ops.length}`}>
            <ol className="divide-y divide-line">
              {shownOps.map((op, i) => (
                <motion.li
                  key={op.index}
                  className="px-4 py-4 min-w-0"
                  initial={{ opacity: 0, transform: 'translateY(6px)' }}
                  animate={{ opacity: 1, transform: 'translateY(0px)' }}
                  transition={{ duration: 0.3, ease: ease.out, delay: Math.min(i, 10) * 0.03 }}
                >
                  <div className="flex flex-wrap items-center gap-2 mb-2">
                    <span className="font-mono text-xs text-fg-muted">#{op.index + 1}</span>
                    <span className="font-mono text-[13px] text-fg">{op.type}</span>
                    {op.resultCode && (
                      <span
                        className={`inline-flex items-center gap-1.5 h-5 px-1.5 rounded font-mono text-[11px] ${
                          op.ok ? 'bg-ok-dim text-ok' : 'bg-err-dim text-err'
                        }`}
                      >
                        {op.resultCode}
                      </span>
                    )}
                  </div>
                  {op.result && !op.ok && <p className="text-sm text-fg-secondary mb-2">{op.result.explanation}</p>}
                  {op.invoke ? (
                    <div className="font-mono text-[12px] leading-relaxed rounded-md border border-line bg-bg p-3 min-w-0">
                      <div className="mb-2 break-all">
                        <Link href={`/contract/${tx.network}/${op.invoke.contractId}`} className="text-syntax-type underline decoration-dotted underline-offset-2">
                          {shorten(op.invoke.contractId, 6)}
                        </Link>
                        <span className="text-fg-muted">.</span>
                        <span className="text-fg font-semibold">{op.invoke.fn}</span>
                        {op.invoke.spec?.outputs[0] !== undefined && (
                          <>
                            <span className="text-fg-muted"> -&gt; </span>
                            <TypeSig type={op.invoke.spec.outputs[0]} />
                          </>
                        )}
                      </div>
                      <Args args={op.invoke.args} />
                      {op.invoke.specNote && <p className="mt-2 font-sans text-xs text-fg-muted">{op.invoke.specNote}</p>}
                    </div>
                  ) : (
                    op.summary && <p className="text-sm text-fg-secondary break-all">{op.summary}</p>
                  )}
                  {op.source && <p className="mt-2 text-xs text-fg-muted break-all">Source account {op.source}</p>}
                </motion.li>
              ))}
            </ol>
            {collapsed && (
              <div className="px-4 py-3 border-t border-line">
                <button
                  type="button"
                  onClick={() => setAllOps(true)}
                  className="text-sm text-fg-secondary hover:text-fg underline underline-offset-2"
                >
                  Show all {tx.ops.length} operations
                </button>
                <span className="ml-2 text-xs text-fg-muted">showing failed operations and the first successful ones</span>
              </div>
            )}
          </Panel>
          {tx.callTree.length > 0 && (
            <Panel title="Call tree" aside={<span className="text-fg-muted">from diagnostic events</span>}>
              <div className="px-4 py-4 overflow-x-auto">
                <ul className="font-mono text-[12px] leading-relaxed min-w-0">
                  {tx.callTree.map((n, i) => (
                    <CallTreeNode key={i} node={n} network={tx.network} failed={failed} />
                  ))}
                </ul>
              </div>
            </Panel>
          )}
        </div>

        <aside className="flex flex-col gap-6 min-w-0">
          <FeesPanel tx={tx} />
          <ReplayPanel tx={tx} />
        </aside>
      </div>
    </div>
  );
}

function WhatHappened({ tx }: { tx: TxInfo }) {
  const failed = tx.status === 'FAILED';
  const he = tx.hostError;
  const soroban = tx.ops.some((o) => o.type === 'invoke_host_function');
  return (
    <Panel title="What happened" aside={<span className={failed ? 'text-err' : 'text-ok'}>{tx.txResult.code}</span>}>
      <div className="px-4 py-4 flex flex-col gap-4">
        <div>
          <p className="font-medium text-fg">{tx.txResult.explanation.title}</p>
          <p className="text-sm text-fg-secondary mt-1">{tx.txResult.explanation.explanation}</p>
        </div>

        {he && (
          <div className="rounded-lg border border-line bg-err-dim p-4 min-w-0">
            <p className="font-mono text-sm text-err break-words">{he.label}</p>
            {he.contractCase ? (
              <p className="mt-2 text-fg">
                <span className="font-mono">
                  {he.contractCase.enumName}::<span className="font-semibold">{he.contractCase.name}</span>
                </span>
                {he.contractCase.doc && <span className="block text-sm text-fg-secondary mt-1">{he.contractCase.doc}</span>}
              </p>
            ) : (
              <p className="mt-2 font-medium text-fg">{he.explanation.title}</p>
            )}
            <p className="text-sm text-fg-secondary mt-1">{he.explanation.explanation}</p>
            {he.explanation.likelyCause && (
              <p className="text-sm text-fg-secondary mt-2">
                <span className="text-fg">Likely cause: </span>
                {he.explanation.likelyCause}
              </p>
            )}
            {he.contractNote && <p className="text-xs text-fg-muted mt-2">{he.contractNote}</p>}
            {he.messages.length > 0 && (
              <ul className="mt-3 flex flex-col gap-1 font-mono text-[12px] text-fg-secondary">
                {he.messages.map((m, i) => (
                  <li key={i} className="break-words">
                    <span className="text-fg-muted">host: </span>
                    {m}
                  </li>
                ))}
              </ul>
            )}
            {he.contractId && (
              <p className="mt-3 text-xs text-fg-muted break-all">
                Raised by{' '}
                <Link href={`/contract/${tx.network}/${he.contractId}`} className="text-fg-secondary underline underline-offset-2">
                  {he.contractId}
                </Link>
              </p>
            )}
          </div>
        )}

        {failed && soroban && !tx.hasDiagnostics && (
          <Notice tone="info" title="No diagnostic events from this RPC">
            The endpoint did not return diagnostic events (public mainnet RPCs usually don&apos;t), so the exact host error
            and call tree aren&apos;t visible here. Replay the transaction with Erstt to see them.
          </Notice>
        )}

        {!failed && tx.returnValue !== null && (
          <p className="font-mono text-[12px] text-fg-secondary break-all">
            <span className="text-fg-muted">returned </span>
            <ScValue value={tx.returnValue} />
          </p>
        )}
      </div>
    </Panel>
  );
}

function CallTreeNode({ node, network, failed }: { node: CallNode; network: NetworkId; failed: boolean }) {
  const broke = failed && !node.returned;
  return (
    <li className="min-w-0">
      <div className="flex items-start gap-2">
        <span className={`mt-[7px] status-dot ${broke ? 'text-err' : 'text-ok'}`} aria-hidden="true" />
        <div className="min-w-0 break-all">
          <Link href={`/contract/${network}/${node.contractId}`} className="text-syntax-type underline decoration-dotted underline-offset-2">
            {shorten(node.contractId, 4)}
          </Link>
          <span className="text-fg-muted">.</span>
          <span className="text-fg font-semibold">{node.fn}</span>
          <span className="text-fg-muted">(</span>
          {node.args.map((a, i) => (
            <span key={i}>
              {i > 0 && <span className="text-fg-muted">, </span>}
              {a.name && <span className="text-fg-secondary">{a.name}: </span>}
              <ScValue value={a.value} max={90} />
            </span>
          ))}
          <span className="text-fg-muted">)</span>
          {node.returned ? (
            node.ret !== null &&
            node.ret !== 'void' && (
              <>
                <span className="text-fg-muted"> -&gt; </span>
                <ScValue value={node.ret} max={90} />
              </>
            )
          ) : (
            broke && <span className="text-err"> did not return</span>
          )}
          {node.errors.map((e, i) => (
            <div key={i} className="text-err">
              {e.label}
              {e.messages.filter((m) => !/^escalating /.test(m)).length > 0 && (
                <span className="text-fg-secondary"> · {e.messages.filter((m) => !/^escalating /.test(m)).join(' · ')}</span>
              )}
            </div>
          ))}
          {node.logs.map((l, i) => (
            <div key={i} className="text-fg-muted">
              log: {l}
            </div>
          ))}
        </div>
      </div>
      {node.children.length > 0 && (
        <ul className="ml-[3px] pl-4 border-l border-line mt-1 flex flex-col gap-1">
          {node.children.map((c, i) => (
            <CallTreeNode key={i} node={c} network={network} failed={failed} />
          ))}
        </ul>
      )}
    </li>
  );
}

function KV({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[8.5rem_minmax(0,1fr)] gap-3 px-4 py-2 text-[13px]">
      <dt className="text-fg-muted">{label}</dt>
      <dd className="min-w-0 text-fg break-words font-mono text-[12px]">{children}</dd>
    </div>
  );
}

const METRIC_LABELS: Record<string, string> = {
  cpu_insn: 'CPU instructions',
  mem_byte: 'Memory bytes',
  read_entry: 'Entries read',
  write_entry: 'Entries written',
  ledger_read_byte: 'Ledger bytes read',
  ledger_write_byte: 'Ledger bytes written',
  read_key_byte: 'Key bytes read',
  write_key_byte: 'Key bytes written',
  read_data_byte: 'Data bytes read',
  write_data_byte: 'Data bytes written',
  read_code_byte: 'Code bytes read',
  write_code_byte: 'Code bytes written',
  emit_event: 'Events emitted',
  emit_event_byte: 'Event bytes',
  invoke_time_nsecs: 'Host time (ns)',
  max_rw_key_byte: 'Largest key',
  max_rw_data_byte: 'Largest data entry',
  max_rw_code_byte: 'Largest code entry',
  max_emit_event_byte: 'Largest event',
};

function FeesPanel({ tx }: { tx: TxInfo }) {
  const nonZero = tx.metrics.filter((m) => m.value !== '0');
  return (
    <Panel title="Fee and resources">
      <dl className="divide-y divide-line">
        <KV label="Fee charged">{stroopsToXlm(tx.feeCharged)}</KV>
        <KV label="Max fee offered">{stroopsToXlm(tx.maxFee)}</KV>
        {tx.resourceFee !== null && <KV label="Resource fee">{stroopsToXlm(tx.resourceFee)}</KV>}
        {tx.sorobanFees && (
          <>
            <KV label="Non-refundable">{stroopsToXlm(tx.sorobanFees.nonRefundable)}</KV>
            <KV label="Refundable used">{stroopsToXlm(tx.sorobanFees.refundable)}</KV>
            <KV label="Rent">{stroopsToXlm(tx.sorobanFees.rent)}</KV>
          </>
        )}
        {tx.declared && (
          <>
            <KV label="Declared CPU">{tx.declared.instructions.toLocaleString('en-US')} insn</KV>
            <KV label="Declared I/O">
              read {tx.declared.readBytes.toLocaleString('en-US')} B · write {tx.declared.writeBytes.toLocaleString('en-US')} B
            </KV>
            <KV label="Footprint">
              {tx.declared.readEntries} read-only · {tx.declared.writeEntries} read-write
            </KV>
          </>
        )}
        {nonZero.map((m) => (
          <KV key={m.name} label={METRIC_LABELS[m.name] ?? m.name}>
            {Number(m.value).toLocaleString('en-US')}
          </KV>
        ))}
        <KV label="Source">{tx.source}</KV>
        {tx.feeSource && <KV label="Fee source">{tx.feeSource}</KV>}
        {tx.memo && <KV label="Memo">{tx.memo}</KV>}
      </dl>
      {nonZero.length > 0 && (
        <p className="px-4 py-2 border-t border-line text-xs text-fg-muted">Measured values come from the host&apos;s core_metrics diagnostic events.</p>
      )}
    </Panel>
  );
}

function ReplayPanel({ tx }: { tx: TxInfo }) {
  const net = tx.network;
  const auth = tx.hostError?.type === 'auth';
  return (
    <Panel title="Replay locally" aside={<span className="text-fg-muted">erst CLI</span>}>
      <div className="flex flex-col gap-4 px-4 py-4">
        <div>
          <p className="text-sm text-fg mb-1">Replay with a full trace</p>
          <p className="text-xs text-fg-secondary mb-2">Runs the transaction in the local simulator with events, budget and source mapping.</p>
          <CommandLine command={`erst debug ${tx.hash} --network ${net}`} label="debug command" />
        </div>
        <div>
          <p className="text-sm text-fg mb-1">One-paragraph root cause</p>
          <CommandLine command={`erst explain ${tx.hash} --network ${net}`} label="explain command" />
        </div>
        <div>
          <p className={`text-sm mb-1 ${auth ? 'text-warn' : 'text-fg'}`}>
            {auth ? 'This failed on authorization: inspect signers and thresholds' : 'Inspect signers and auth thresholds'}
          </p>
          <CommandLine command={`erst auth-debug ${tx.hash} --network ${net}`} label="auth-debug command" />
        </div>
      </div>
    </Panel>
  );
}
