// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { Check, ExternalLink, Link2, Play, Square, Terminal } from 'lucide-react';
import StarButton from '@/components/StarButton';
import ThemeToggle from '@/components/ThemeToggle';
import Logo from '@/components/icons/Logo';
import EditorSkeleton from '@/components/EditorSkeleton';
import ResultsPanel, { type ResultView } from '@/components/ResultsPanel';
import type { RevealRequest } from '@/components/CodeEditor';
import { ApiUnreachableError, apiBase, fetchHealth, runContract, type ErrorBody, type RunResponse, type TypedArg } from '@/lib/api';
import { checkArg, fieldKindFor, PLACEHOLDER, shellQuote } from '@/lib/args';
import { parseContractErrors, parseContractFns } from '@/lib/rustSource';
import { decodeShare, encodeShare, readShareHash } from '@/lib/share';
import { DEFAULT_TEMPLATE, TEMPLATES, type Template } from '@/lib/templates';
import { useResolvedTheme } from '@/lib/useResolvedTheme';
import styles from './page.module.css';

const CodeEditor = dynamic(() => import('@/components/CodeEditor'), {
  ssr: false,
  loading: () => <EditorSkeleton />,
});

const README_URL = 'https://github.com/dotandev/hintents/blob/main/playground-api/README.md';
const DOCKER_CMD = 'docker build -t erst-playground-api playground-api\ndocker run --rm -p 8080:8080 erst-playground-api';

type Phase = 'idle' | 'starting' | 'compiling' | 'running' | 'done';
type ApiStatus = 'checking' | 'online' | 'offline';
type Failure = { kind: 'unreachable' } | { kind: 'api'; http: number; body: ErrorBody } | null;

function statusText(phase: Phase, view: ResultView | null, failure: Failure, fn: string, api: ApiStatus): { text: string; state: string } {
  if (phase === 'starting') return { text: 'Sending the contract to playground-api', state: 'busy' };
  if (phase === 'compiling') return { text: 'Compiling with soroban-sdk 27 for wasm32v1-none', state: 'busy' };
  if (phase === 'running') return { text: `Running ${fn} in erst-sim`, state: 'busy' };
  if (failure?.kind === 'unreachable') return { text: 'Cannot reach playground-api', state: 'err' };
  if (failure?.kind === 'api') {
    return { text: failure.body.message, state: failure.body.status === 'busy' || failure.body.status === 'rate_limited' ? 'warn' : 'err' };
  }
  if (!view) return api === 'offline' ? { text: 'Compile server not reachable', state: 'warn' } : { text: 'Ready', state: 'idle' };
  if (view.source === 'example') return { text: 'Showing an example result, not a real run', state: 'idle' };
  const r = view.response;
  switch (r.status) {
    case 'success':
      return { text: `${r.function} returned`, state: 'ok' };
    case 'runtime_error':
      return { text: `${r.function} failed`, state: 'err' };
    case 'compile_error': {
      const n = r.diagnostics.filter((d) => d.level === 'error').length;
      return { text: `Build failed with ${n} error${n === 1 ? '' : 's'}`, state: 'err' };
    }
    case 'rejected':
      return { text: 'Source rejected before compiling', state: 'err' };
    case 'timeout':
      return { text: `${r.phase === 'compile' ? 'Build' : 'Run'} timed out`, state: 'warn' };
  }
}

export default function Playground() {
  const theme = useResolvedTheme();
  const [template, setTemplate] = useState<Template>(DEFAULT_TEMPLATE);
  const [code, setCode] = useState(DEFAULT_TEMPLATE.code);
  const [fnName, setFnName] = useState(DEFAULT_TEMPLATE.fn);
  const [argText, setArgText] = useState<Record<string, string>>(DEFAULT_TEMPLATE.args);
  const [showArgErrors, setShowArgErrors] = useState(false);

  const [apiStatus, setApiStatus] = useState<ApiStatus>('checking');
  const [phase, setPhase] = useState<Phase>('idle');
  const [elapsed, setElapsed] = useState(0);
  const [view, setView] = useState<ResultView | null>(null);
  const [failure, setFailure] = useState<Failure>(null);
  const [ranCode, setRanCode] = useState<string | null>(null);
  const [reveal, setReveal] = useState<RevealRequest>();
  const [linkCopied, setLinkCopied] = useState(false);
  const [registryContract, setRegistryContract] = useState<string | null>(null);
  const [modKey, setModKey] = useState('Ctrl');

  const runAbort = useRef<AbortController | null>(null);
  const viewId = useRef(0);
  const argRefs = useRef<Record<string, HTMLInputElement | null>>({});

  const fns = useMemo(() => parseContractFns(code), [code]);
  const errorVariants = useMemo(() => parseContractErrors(code), [code]);
  const currentFn = fns.find((f) => f.name === fnName);
  const busy = phase === 'starting' || phase === 'compiling' || phase === 'running';

  // Keep the selected function valid as the source changes.
  useEffect(() => {
    if (fns.length > 0 && !fns.some((f) => f.name === fnName)) setFnName(fns[0].name);
  }, [fns, fnName]);

  const argChecks = useMemo(
    () =>
      (currentFn?.params ?? []).map((p) => ({
        param: p,
        kind: fieldKindFor(p.type),
        check: checkArg(fieldKindFor(p.type), argText[p.name] ?? ''),
      })),
    [currentFn, argText],
  );

  const loadTemplate = (t: Template) => {
    setTemplate(t);
    setCode(t.code);
    setFnName(t.fn);
    setArgText(t.args);
    setShowArgErrors(false);
    setView(null);
    setFailure(null);
  };

  // Initial state: a share link wins, then ?template=, then the default.
  useEffect(() => {
    setModKey(/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘' : 'Ctrl');
    const params = new URLSearchParams(window.location.search);
    setRegistryContract(params.get('contract'));
    const payload = readShareHash();
    if (payload) {
      decodeShare(payload).then((state) => {
        if (!state) return;
        setCode(state.code);
        setFnName(state.fn);
        setArgText(state.args);
        const match = TEMPLATES.find((t) => t.code === state.code);
        if (match) setTemplate(match);
      });
    } else {
      const t = TEMPLATES.find((x) => x.id === params.get('template'));
      if (t) loadTemplate(t);
    }
    const ctrl = new AbortController();
    fetchHealth(ctrl.signal).then(
      () => setApiStatus('online'),
      (err) => {
        if ((err as Error).name !== 'AbortError') setApiStatus('offline');
      },
    );
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Elapsed clock while a run is in flight.
  useEffect(() => {
    if (!busy) return;
    const start = performance.now();
    setElapsed(0);
    const id = window.setInterval(() => setElapsed(performance.now() - start), 100);
    return () => window.clearInterval(id);
  }, [busy]);

  const showExample = () => {
    setFailure(null);
    setView({ source: 'example', response: template.example, id: ++viewId.current });
  };

  const jumpTo = useCallback((line: number, column?: number) => {
    setReveal({ line, column, nonce: Date.now() });
  }, []);

  const run = useCallback(async () => {
    if (busy) return;
    if (!currentFn) {
      setFailure({
        kind: 'api',
        http: 0,
        body: { status: 'invalid_request', message: 'No public contract function found. Add a pub fn inside #[contractimpl].' },
      });
      return;
    }
    const bad = argChecks.find((a) => !a.check.ok);
    if (bad) {
      setShowArgErrors(true);
      argRefs.current[bad.param.name]?.focus();
      return;
    }
    const args = argChecks.map((a) => (a.check as { ok: true; arg: TypedArg }).arg);

    runAbort.current?.abort();
    const ctrl = new AbortController();
    runAbort.current = ctrl;
    setFailure(null);
    setPhase('starting');
    const submitted = code;
    try {
      const result = await runContract({ code: submitted, function: currentFn.name, args }, (p) => setPhase(p), ctrl.signal);
      setApiStatus('online');
      if (result.kind === 'run') {
        setRanCode(submitted);
        setView({ source: 'live', response: result.body, id: ++viewId.current });
        const firstError = result.body.diagnostics.find((d) => d.level === 'error' && d.line);
        if ((result.body.status === 'compile_error' || result.body.status === 'rejected') && firstError) {
          setReveal({ line: firstError.line!, column: firstError.column, nonce: Date.now() });
        }
      } else {
        setFailure({ kind: 'api', http: result.http, body: result.body });
      }
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      if (err instanceof ApiUnreachableError) {
        setApiStatus('offline');
        setFailure({ kind: 'unreachable' });
        setView(null);
      } else {
        setFailure({ kind: 'api', http: 0, body: { status: 'internal', message: (err as Error).message } });
      }
    } finally {
      if (runAbort.current === ctrl) {
        runAbort.current = null;
        setPhase('done');
      }
    }
  }, [busy, currentFn, argChecks, code]);

  const cancel = () => {
    runAbort.current?.abort();
    runAbort.current = null;
    setPhase('done');
  };

  // Cmd/Ctrl+Enter anywhere on the page (Monaco handles it inside the editor).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey)) return;
      if ((e.target as HTMLElement)?.closest?.('.monaco-editor')) return;
      e.preventDefault();
      run();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [run]);

  const copyLink = async () => {
    const payload = await encodeShare({ code, fn: fnName, args: argText });
    const url = `${window.location.origin}${window.location.pathname}#s=${payload}`;
    window.history.replaceState(null, '', url);
    try {
      await navigator.clipboard.writeText(url);
      setLinkCopied(true);
      window.setTimeout(() => setLinkCopied(false), 1800);
    } catch {
      // Clipboard blocked: the URL bar now holds the link.
    }
  };

  // Markers only apply to the code they were produced for.
  const liveResponse: RunResponse | null = view?.source === 'live' && ranCode === code ? view.response : null;
  const editorDiagnostics = liveResponse?.diagnostics ?? [];
  let errorLine: number | undefined;
  if (liveResponse?.status === 'runtime_error') {
    const e = liveResponse.error;
    errorLine =
      e.sourceLocation?.line ?? (e.contractCode !== undefined ? errorVariants.find((v) => v.code === e.contractCode)?.line : undefined);
  }

  const status = statusText(phase, view, failure, currentFn?.name ?? fnName, apiStatus);
  const cliArgs = argChecks.map((a) => `--args ${shellQuote(argText[a.param.name] ?? '')}`).join(' ');
  const cliCommand = `cargo build --release --target wasm32v1-none\nerst debug --wasm target/wasm32v1-none/release/playground_contract.wasm${cliArgs ? ' ' + cliArgs : ''}`;

  const exampleAvailable = code === template.code;
  let doneSeconds = '';
  if (!busy && view?.source === 'live' && 'timings' in view.response) {
    const t = view.response.timings;
    doneSeconds = `${((t.queueMs + t.compileMs + (t.runMs ?? 0)) / 1000).toFixed(1)}s`;
  }

  const emptyState =
    apiStatus === 'offline' || failure?.kind === 'unreachable' ? (
      <div className={styles.notice} data-tone="err">
        <h2 className={styles.noticeTitle}>The compile server is not reachable</h2>
        <p>
          Runs go to playground-api at <code>{apiBase()}</code>, which compiles the contract with the Rust toolchain and runs it in
          erst-sim. Nothing answered there, so nothing was compiled or run.
        </p>
        <p>To run contracts locally, start the API from the repository root:</p>
        <pre className={styles.cmd}>{DOCKER_CMD}</pre>
        <p className={styles.noticeLinks}>
          <a href={README_URL} target="_blank" rel="noreferrer">
            Setup and sandbox notes <ExternalLink size={12} aria-hidden="true" />
          </a>
          {exampleAvailable && (
            <button type="button" className={styles.btnGhost} onClick={showExample}>
              Show an example result
            </button>
          )}
        </p>
      </div>
    ) : failure?.kind === 'api' ? (
      <div className={styles.notice} data-tone="err">
        <h2 className={styles.noticeTitle}>
          {failure.body.status === 'busy' || failure.body.status === 'rate_limited' ? 'The compile server is busy' : 'The run did not start'}
        </h2>
        <p>{failure.body.message}</p>
        {failure.body.status === 'unavailable' && (
          <p className={styles.noticeLinks}>
            <a href={README_URL} target="_blank" rel="noreferrer">
              Setup and sandbox notes <ExternalLink size={12} aria-hidden="true" />
            </a>
          </p>
        )}
      </div>
    ) : (
      <div className={styles.notice}>
        <h2 className={styles.noticeTitle}>Run a function to see what it does</h2>
        <p>
          Pick a function, fill in its arguments, and press Run ({modKey}+Enter). You get the return value, events, the CPU and memory
          budget, and any error mapped back to your source.
        </p>
        {registryContract && (
          <p className={styles.warnLine}>
            Opened from the registry ({registryContract}). The registry does not store source yet, so paste the contract&apos;s code into
            the editor.
          </p>
        )}
        {exampleAvailable && (
          <p>
            <button type="button" className={styles.btnGhost} onClick={showExample}>
              Show an example result for this template
            </button>
          </p>
        )}
      </div>
    );

  return (
    <div className={styles.container}>
      <header className={styles.header}>
        <div className={styles.title}>
          <span className={styles.brandIcon}>
            <Logo size={18} />
          </span>
          <a href="https://erstt.xyz" className={styles.brandLink}>
            Erstt
          </a>
          <span className={styles.slash} aria-hidden="true">
            /
          </span>
          <span>Playground</span>
          <span className={styles.apiDot} data-state={apiStatus} title={`Compile server: ${apiStatus}`}>
            <span className={styles.srOnly}>Compile server {apiStatus}</span>
          </span>
        </div>
        <div className={styles.actions}>
          <ThemeToggle />
          <span className={styles.star}>
            <StarButton repo="dotandev/hintents" />
          </span>
          <span className={styles.divider} aria-hidden="true" />
          {busy && (
            <button type="button" className={styles.btnSecondary} onClick={cancel}>
              <Square size={11} fill="currentColor" aria-hidden="true" /> Cancel
            </button>
          )}
          <button
            type="button"
            className={styles.btnRun}
            onClick={run}
            disabled={busy}
            aria-busy={busy}
            aria-keyshortcuts="Control+Enter Meta+Enter"
          >
            <Play size={13} fill="currentColor" aria-hidden="true" />
            <span>{busy ? 'Running' : 'Run'}</span>
            <kbd className={styles.kbd}>{modKey}+Enter</kbd>
          </button>
        </div>
      </header>

      <main className={styles.workspace}>
        <section className={styles.editorPane} aria-label="Editor">
          <div className={styles.paneHeader}>
            <span className={styles.fileName}>src/lib.rs</span>
            <div className={styles.paneTools}>
              <label className={styles.selectWrap}>
                <span className={styles.srOnly}>Template</span>
                <select
                  className={styles.select}
                  value={template.id}
                  onChange={(e) => {
                    const t = TEMPLATES.find((x) => x.id === e.target.value)!;
                    if (code !== template.code && !window.confirm('Replace your edits with this template?')) return;
                    loadTemplate(t);
                  }}
                >
                  {TEMPLATES.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" className={styles.btnTool} onClick={copyLink} aria-label={linkCopied ? 'Link copied' : 'Copy share link'}>
                {linkCopied ? <Check size={13} aria-hidden="true" /> : <Link2 size={13} aria-hidden="true" />}
                <span aria-live="polite">{linkCopied ? 'Link copied' : 'Copy link'}</span>
              </button>
            </div>
          </div>
          <div className={styles.editorWrapper}>
            <CodeEditor
              value={code}
              onChange={setCode}
              diagnostics={editorDiagnostics}
              errorLine={errorLine}
              reveal={reveal}
              theme={theme}
              onRun={run}
            />
          </div>
        </section>

        <section className={styles.side} aria-label="Run">
          <div className={styles.invoke}>
            <div className={styles.invokeRow}>
              <label className={styles.fieldLabel} htmlFor="fn-select">
                Function
              </label>
              {fns.length > 0 ? (
                <select
                  id="fn-select"
                  className={`${styles.select} ${styles.fnSelect}`}
                  value={currentFn?.name ?? ''}
                  onChange={(e) => setFnName(e.target.value)}
                >
                  {fns.map((f) => (
                    <option key={f.name} value={f.name}>
                      {f.name}({f.params.map((p) => p.name).join(', ')})
                    </option>
                  ))}
                </select>
              ) : (
                <span className={styles.warnLine}>No pub fn found in a #[contractimpl] block.</span>
              )}
            </div>
            {currentFn?.returns && (
              <div className={styles.signature}>
                <span>returns</span> <code>{currentFn.returns}</code>
              </div>
            )}
            {argChecks.length > 0 && (
              <div className={styles.args}>
                {argChecks.map(({ param, kind, check }) => {
                  const id = `arg-${param.name}`;
                  const invalid = showArgErrors && !check.ok;
                  return (
                    <div key={param.name} className={styles.argRow}>
                      <label htmlFor={id} className={styles.argLabel}>
                        <span>{param.name}</span>
                        <code>{param.type}</code>
                      </label>
                      <input
                        id={id}
                        ref={(el) => {
                          argRefs.current[param.name] = el;
                        }}
                        className={styles.input}
                        value={argText[param.name] ?? ''}
                        placeholder={PLACEHOLDER[kind]}
                        spellCheck={false}
                        autoCapitalize="off"
                        autoComplete="off"
                        aria-invalid={invalid || undefined}
                        aria-describedby={invalid ? `${id}-err` : undefined}
                        onChange={(e) => setArgText((prev) => ({ ...prev, [param.name]: e.target.value }))}
                      />
                      {invalid && !check.ok && (
                        <span id={`${id}-err`} className={styles.argError}>
                          {(check as { message: string }).message}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className={styles.status} data-state={status.state} aria-busy={busy}>
            <span className={styles.statusDot} aria-hidden="true" />
            <span className={styles.statusText} role="status" aria-live="polite">
              {status.text}
            </span>
            <span className={styles.elapsed} aria-hidden="true">
              {busy ? `${(elapsed / 1000).toFixed(1)}s` : doneSeconds}
            </span>
            <span className={styles.progress} data-active={busy || undefined} aria-hidden="true">
              <span className={styles.progressFill} />
            </span>
          </div>

          <div className={styles.results}>
            <ResultsPanel view={view} errorVariants={errorVariants} onJump={jumpTo} empty={emptyState} />
          </div>

          <details className={styles.cli}>
            <summary>
              <Terminal size={13} aria-hidden="true" /> Run it with the erst CLI
            </summary>
            <pre className={styles.cmd}>{cliCommand}</pre>
            <p>
              <code>erst debug --wasm</code> replays the contract locally against mock state. It does not take a function name yet, so the
              playground builds the invocation for erst-sim itself.
            </p>
          </details>
        </section>
      </main>
    </div>
  );
}
