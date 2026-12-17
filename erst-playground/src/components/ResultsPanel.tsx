// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import React, { useEffect, useState } from 'react';
import { AlertTriangle, Check, Copy, CornerDownRight, Info, XCircle } from 'lucide-react';
import type { Budget, Diagnostic, EventOut, RunResponse, RuntimeError } from '@/lib/api';
import type { ContractErrorVariant } from '@/lib/rustSource';
import styles from './ResultsPanel.module.css';

type Tab = 'output' | 'events' | 'budget' | 'raw';

export interface ResultView {
  source: 'live' | 'example';
  response: RunResponse;
  /** Changes per run, to restart the reveal animation and reset the tab. */
  id: number;
}

interface Props {
  view: ResultView | null;
  errorVariants: ContractErrorVariant[];
  onJump: (line: number, column?: number) => void;
  empty: React.ReactNode;
}

const KIND_LABEL: Record<RuntimeError['kind'], string> = {
  contract: 'Contract error',
  auth: 'Authorization failed',
  budget: 'Out of budget',
  trap: 'WASM trap',
  storage: 'Storage error',
  host: 'Host error',
  timeout: 'Timed out',
};

const KIND_HINT: Partial<Record<RuntimeError['kind'], string>> = {
  auth: 'The playground runs without signatures or auth entries, so every require_auth call fails here.',
  budget: 'The call used more CPU instructions or memory than a transaction may.',
  storage:
    'Only instance storage can take new keys in the playground; persistent and temporary keys must already exist. See the README.',
  trap: 'The WASM VM stopped execution: a panic, an overflow, or an explicit trap.',
};

function formatNumber(n: number): string {
  return n.toLocaleString('en-US');
}

function DiagnosticList({ diagnostics, onJump }: { diagnostics: Diagnostic[]; onJump: Props['onJump'] }) {
  if (diagnostics.length === 0) return null;
  return (
    <ul className={styles.diagList}>
      {diagnostics.map((d, i) => {
        const Icon = d.level === 'error' ? XCircle : d.level === 'warning' ? AlertTriangle : Info;
        const body = (
          <>
            <Icon size={14} className={styles.diagIcon} aria-hidden="true" />
            <span className={styles.diagText}>
              <span className={styles.diagMessage}>{d.message}</span>
              {d.notes?.map((n, k) => (
                <span key={k} className={styles.diagNote}>
                  {n}
                </span>
              ))}
            </span>
            <span className={styles.diagMeta}>
              {d.code && <span>{d.code}</span>}
              {d.line && <span>{`${d.line}:${d.column ?? 1}`}</span>}
            </span>
          </>
        );
        return (
          <li key={i} data-level={d.level}>
            {d.line ? (
              <button type="button" className={styles.diag} onClick={() => onJump(d.line!, d.column)} aria-label={`${d.level} on line ${d.line}: ${d.message}. Jump to line.`}>
                {body}
              </button>
            ) : (
              <div className={styles.diag}>{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function ErrorDetail({ error, variants, onJump }: { error: RuntimeError; variants: ContractErrorVariant[]; onJump: Props['onJump'] }) {
  const mapped = error.contractCode !== undefined ? variants.filter((v) => v.code === error.contractCode) : [];
  const hint = KIND_HINT[error.kind];
  return (
    <div className={styles.errorBlock}>
      <div className={styles.errorHead}>
        <XCircle size={15} aria-hidden="true" />
        <span>{KIND_LABEL[error.kind]}</span>
        {error.hostType && (
          <code className={styles.errorCode}>
            Error({error.hostType}, {error.contractCode !== undefined ? `#${error.contractCode}` : error.hostCode})
          </code>
        )}
      </div>

      {mapped.length > 0 && (
        <div className={styles.mapped}>
          {mapped.map((v) => (
            <button key={`${v.enumName}-${v.variant}`} type="button" className={styles.mappedRow} onClick={() => onJump(v.line)}>
              <CornerDownRight size={13} aria-hidden="true" />
              <code>
                {v.enumName}::<strong>{v.variant}</strong> = {v.code}
              </code>
              <span className={styles.lineRef}>line {v.line}</span>
            </button>
          ))}
        </div>
      )}
      {error.kind === 'contract' && mapped.length === 0 && (
        <p className={styles.muted}>No #[contracterror] variant in the source has code {error.contractCode}.</p>
      )}
      {hint && <p className={styles.muted}>{hint}</p>}

      {error.sourceLocation && (
        <button type="button" className={styles.mappedRow} onClick={() => onJump(error.sourceLocation!.line, error.sourceLocation!.column)}>
          <CornerDownRight size={13} aria-hidden="true" />
          <code>
            {error.sourceLocation.file}:{error.sourceLocation.line}
          </code>
          <span className={styles.lineRef}>failed here</span>
        </button>
      )}

      {error.stackTrace && error.stackTrace.length > 0 && (
        <div className={styles.section}>
          <div className={styles.label}>Stack trace</div>
          <ol className={styles.frames}>
            {error.stackTrace.map((f) => (
              <li key={f.index}>
                <span className={styles.frameIdx}>#{f.index}</span>
                <span className={styles.frameFn}>{f.function ?? '<unknown>'}</span>
                {f.location ? (
                  <button type="button" className={styles.linkish} onClick={() => onJump(f.location!.line, f.location!.column)}>
                    {f.location.file}:{f.location.line}
                  </button>
                ) : f.wasmOffset !== undefined ? (
                  <span className={styles.muted}>@ 0x{f.wasmOffset.toString(16)}</span>
                ) : null}
              </li>
            ))}
          </ol>
        </div>
      )}

      <details className={styles.details}>
        <summary>Host message</summary>
        <pre className={styles.pre}>{error.message}</pre>
      </details>
    </div>
  );
}

function EventRow({ e }: { e: EventOut }) {
  return (
    <li className={styles.event} data-failed={!e.inSuccessfulCall || undefined}>
      <div className={styles.eventTopics}>
        {e.topics.map((t, i) => (
          <span key={i} className={styles.topic} title={t.type}>
            {t.display}
          </span>
        ))}
      </div>
      <div className={styles.eventData}>
        <span className={styles.typeTag}>{e.data.type}</span>
        <code>{e.data.display}</code>
      </div>
    </li>
  );
}

function BudgetBars({ budget }: { budget: Budget }) {
  const rows = [
    { label: 'CPU instructions', used: budget.cpuInstructions, limit: budget.cpuLimit },
    { label: 'Memory bytes', used: budget.memoryBytes, limit: budget.memoryLimit },
  ];
  return (
    <div className={styles.budget}>
      {rows.map((r) => {
        const pct = r.limit > 0 ? (r.used / r.limit) * 100 : 0;
        const level = pct >= 90 ? 'high' : pct >= 60 ? 'mid' : 'low';
        return (
          <div key={r.label} className={styles.budgetRow}>
            <div className={styles.budgetHead}>
              <span>{r.label}</span>
              <span className={styles.budgetNums}>
                {formatNumber(r.used)} / {formatNumber(r.limit)} <strong>{pct < 0.1 && pct > 0 ? '<0.1' : pct.toFixed(1)}%</strong>
              </span>
            </div>
            <div
              className={styles.bar}
              role="meter"
              aria-label={r.label}
              aria-valuemin={0}
              aria-valuemax={r.limit}
              aria-valuenow={r.used}
              aria-valuetext={`${pct.toFixed(1)} percent of the limit`}
            >
              <span className={styles.barFill} data-level={level} style={{ ['--fill' as string]: String(Math.min(1, pct / 100)) }} />
            </div>
          </div>
        );
      })}
      <p className={styles.muted}>Limits are erst-sim&apos;s per-transaction reference values.</p>
    </div>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={styles.copy}
      onClick={() => {
        navigator.clipboard?.writeText(text).then(
          () => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          },
          () => undefined,
        );
      }}
    >
      {copied ? <Check size={13} /> : <Copy size={13} />}
      <span>{copied ? 'Copied' : label}</span>
    </button>
  );
}

export default function ResultsPanel({ view, errorVariants, onJump, empty }: Props) {
  const [tab, setTab] = useState<Tab>('output');
  useEffect(() => setTab('output'), [view?.id]);

  if (!view) return <div className={styles.empty}>{empty}</div>;

  const r = view.response;
  const ran = r.status === 'success' || r.status === 'runtime_error';
  const events = ran ? r.events : [];
  const diagEvents = ran ? r.diagnosticEvents : [];
  const tabs: Array<{ id: Tab; label: string; count?: number }> = [
    { id: 'output', label: 'Output' },
    { id: 'events', label: 'Events', count: ran ? events.length : undefined },
    { id: 'budget', label: 'Budget' },
    { id: 'raw', label: 'Raw JSON' },
  ];

  return (
    <div className={styles.root}>
      <div className={styles.tabs} role="tablist" aria-label="Result views">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`panel-${t.id}`}
            className={styles.tab}
            onClick={() => setTab(t.id)}
          >
            {t.label}
            {t.count !== undefined && <span className={styles.count}>{t.count}</span>}
          </button>
        ))}
      </div>
      {view.source === 'example' && (
        <div className={styles.exampleTag}>
          Example result for this template, written by hand. It is not a run: start playground-api to run the contract.
        </div>
      )}

      <div key={`${view.id}-${tab}`} className={styles.body} role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === 'output' && (
          <>
            {r.status === 'success' && (
              <div className={styles.section}>
                <div className={styles.label}>Return value</div>
                {r.returnValue ? (
                  <div className={styles.returnValue}>
                    <span className={styles.typeTag}>{r.returnValue.type}</span>
                    <code>{r.returnValue.display}</code>
                  </div>
                ) : (
                  <p className={styles.muted}>The simulator reported no return value.</p>
                )}
              </div>
            )}
            {r.status === 'runtime_error' && <ErrorDetail error={r.error} variants={errorVariants} onJump={onJump} />}
            {r.status === 'timeout' && (
              <p className={styles.timeout}>
                The {r.phase === 'compile' ? 'build' : 'run'} went past the {Math.round(r.limitMs / 1000)}s limit and was stopped.
              </p>
            )}
            {(r.status === 'compile_error' || r.status === 'rejected') && (
              <p className={styles.muted}>
                {r.status === 'rejected'
                  ? 'The playground refused to compile this source. Each item says why; click to jump to it.'
                  : `${r.diagnostics.filter((d) => d.level === 'error').length} compile error(s). Click one to jump to it.`}
              </p>
            )}
            <DiagnosticList diagnostics={r.diagnostics} onJump={onJump} />
            {ran && r.logs.length > 0 && (
              <div className={styles.section}>
                <div className={styles.label}>Simulator log</div>
                <pre className={styles.pre}>{r.logs.join('\n')}</pre>
              </div>
            )}
            {ran && (
              <p className={styles.meta}>
                {r.wasm.size > 0 && <span>WASM {formatNumber(r.wasm.size)} B</span>}
                <span>compile {(r.timings.compileMs / 1000).toFixed(1)}s</span>
                {r.timings.runMs !== undefined && <span>run {r.timings.runMs} ms</span>}
              </p>
            )}
          </>
        )}

        {tab === 'events' && (
          <>
            {!ran && <p className={styles.muted}>Events appear after a run.</p>}
            {ran && events.length === 0 && <p className={styles.muted}>The contract published no events.</p>}
            {events.length > 0 && (
              <ul className={styles.events}>
                {events.map((e, i) => (
                  <EventRow key={i} e={e} />
                ))}
              </ul>
            )}
            {diagEvents.length > 0 && (
              <div className={styles.section}>
                <div className={styles.label}>Diagnostic events ({diagEvents.length})</div>
                <ul className={styles.events}>
                  {diagEvents.map((e, i) => (
                    <EventRow key={i} e={e} />
                  ))}
                </ul>
              </div>
            )}
            {r.status === 'runtime_error' && (
              <p className={styles.muted}>erst-sim does not return events for failed runs yet.</p>
            )}
          </>
        )}

        {tab === 'budget' && (
          <>
            {ran && r.budget ? (
              <BudgetBars budget={r.budget} />
            ) : (
              <p className={styles.muted}>
                {ran ? 'erst-sim reports the budget for successful runs only.' : 'The budget appears after a successful run.'}
              </p>
            )}
          </>
        )}

        {tab === 'raw' && (
          <div className={styles.section}>
            <div className={styles.rawHead}>
              <div className={styles.label}>{view.source === 'example' ? 'Example response' : 'Response from playground-api'}</div>
              <CopyButton text={JSON.stringify(r, null, 2)} label="Copy JSON" />
            </div>
            <pre className={styles.pre}>{JSON.stringify(r, null, 2)}</pre>
          </div>
        )}
      </div>
    </div>
  );
}
