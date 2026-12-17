// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useInView } from 'motion/react';
import { useReducedMotionSafe } from '@/lib/useReducedMotionSafe';
import { RotateCcw } from 'lucide-react';
import { duration, ease } from '@/lib/motion';
import { trackSpotlight } from '@/lib/spotlight';
import styles from './HeroReplay.module.css';

// A replay of one failing token transfer, played the way `erst debug` reports
// it: command, fetch, local replay (a scan runs down the source), trap, then a
// drawn link from the mapped log line to the Rust line that panicked.

const COMMAND = 'erst debug 7b3c…e91f --network testnet';

type Kind = 'ok' | 'run' | 'err' | 'hint';

const STEPS: { kind: Kind; text: string; detail?: string }[] = [
  { kind: 'ok', text: 'Fetched envelope', detail: 'ledger 1,482,113' },
  { kind: 'ok', text: 'Loaded ledger state', detail: '6 entries' },
  { kind: 'run', text: 'Replaying in erst-sim' },
  { kind: 'err', text: 'Trapped: Error(Contract, #3)', detail: 'InsufficientBalance' },
  { kind: 'hint', text: 'Mapped to src/lib.rs:42' },
];

const SOURCE: string[] = [
  'pub fn transfer(env: Env, from: Address, to: Address, amount: i128) {',
  '    from.require_auth();',
  '    let balance = read_balance(&env, &from);',
  '    if balance < amount {',
  '        panic_with_error!(&env, Error::InsufficientBalance);',
  '    }',
  '    write_balance(&env, &from, balance - amount);',
];
const FIRST_LINE = 38;
const TRAP_INDEX = 4; // line 42

// Phase n is reached at PHASES[n] ms: 0 typing, 1..5 steps appear, 6 mapped.
const TYPE_MS = 900;
const REPLAY_MS = 1000;
const PHASES = [0, TYPE_MS + 150, TYPE_MS + 450, TYPE_MS + 750, TYPE_MS + 750 + REPLAY_MS, TYPE_MS + 2100 + 0, TYPE_MS + 2350];
const FINAL = PHASES.length - 1;

const MARK: Record<Kind, string> = { ok: '\u2713', run: '▸', err: '\u2717', hint: '→' };

type Link = { d: string; x1: number; y1: number; x2: number; y2: number; w: number; h: number };

export default function HeroReplay() {
  const reduce = useReducedMotionSafe();
  const frame = useRef<HTMLDivElement>(null);
  const hintText = useRef<HTMLSpanElement>(null);
  const trapLine = useRef<HTMLDivElement>(null);
  const sourceBox = useRef<HTMLPreElement>(null);
  const inView = useInView(frame, { once: true, margin: '-15% 0px' });
  const [phase, setPhase] = useState(0);
  const [typed, setTyped] = useState(0);
  const [run, setRun] = useState(0);
  const [link, setLink] = useState<Link | null>(null);
  const [scanTo, setScanTo] = useState(0);

  const showFinal = useCallback(() => {
    setTyped(COMMAND.length);
    setPhase(FINAL);
  }, []);

  useEffect(() => {
    if (reduce) {
      showFinal();
      return;
    }
    if (!inView) return;

    setPhase(0);
    setTyped(0);
    const timers: ReturnType<typeof setTimeout>[] = [];
    const perChar = TYPE_MS / COMMAND.length;
    for (let i = 1; i <= COMMAND.length; i++) {
      timers.push(setTimeout(() => setTyped(i), i * perChar));
    }
    PHASES.forEach((at, p) => {
      if (p > 0) timers.push(setTimeout(() => setPhase(p), at));
    });
    return () => timers.forEach(clearTimeout);
  }, [inView, reduce, run, showFinal]);

  const done = phase === FINAL;
  const stepsShown = Math.max(0, Math.min(STEPS.length, phase));
  const replaying = phase === 3;

  // Measure the link from the "Mapped to" log line to source line 42. Only
  // drawn when the panels sit side by side.
  const measure = useCallback(() => {
    const f = frame.current;
    const a = hintText.current;
    const b = trapLine.current;
    const src = sourceBox.current;
    if (src && b) setScanTo(b.offsetTop);
    if (!f || !a || !b || window.innerWidth < 900) {
      setLink(null);
      return;
    }
    const fr = f.getBoundingClientRect();
    const ar = a.getBoundingClientRect();
    const br = b.getBoundingClientRect();
    const x1 = ar.right - fr.left + 10;
    const y1 = ar.top + ar.height / 2 - fr.top;
    const x2 = br.left - fr.left + 6;
    const y2 = br.top + br.height / 2 - fr.top;
    const mid = (x1 + x2) / 2;
    setLink({ d: `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`, x1, y1, x2, y2, w: fr.width, h: fr.height });
  }, []);

  useLayoutEffect(() => {
    measure();
  }, [measure, phase]);

  useEffect(() => {
    const f = frame.current;
    if (!f || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(f);
    return () => ro.disconnect();
  }, [measure]);

  return (
    <div ref={frame} className={styles.frame} onPointerMove={trackSpotlight}>
      <div className={styles.panel} aria-label="Replay of a failed transaction" role="group">
        <div className={styles.panelHeader}>
          <span>replay</span>
          <span className={styles.status} data-state={done ? 'err' : 'run'}>
            {done ? 'failed at :42' : 'running'}
          </span>
        </div>
        <div className={styles.log}>
          <div className={styles.command}>
            <span className={styles.prompt}>$</span>
            <span>{COMMAND.slice(0, typed)}</span>
            {!done && typed < COMMAND.length && <span className={styles.caret} aria-hidden="true" />}
          </div>
          {STEPS.slice(0, stepsShown).map((step, i) => {
            const kind = step.kind === 'run' && !replaying ? 'ok' : step.kind;
            return (
              <motion.div
                key={`${run}-${i}`}
                className={styles.step}
                data-kind={kind}
                initial={reduce ? false : { opacity: 0, transform: 'translateX(-6px)' }}
                animate={{ opacity: 1, transform: 'translateX(0px)' }}
                transition={{ duration: duration.fast, ease: ease.out }}
              >
                <span className={styles.mark}>{MARK[kind]}</span>
                <span ref={step.kind === 'hint' ? hintText : undefined}>{step.text}</span>
                {step.kind === 'run' && (
                  <span className={styles.bar} aria-hidden="true">
                    <motion.span
                      className={styles.barFill}
                      initial={reduce ? false : { scaleX: 0 }}
                      animate={{ scaleX: 1 }}
                      transition={{ duration: reduce ? 0 : REPLAY_MS / 1000, ease: ease.inOut }}
                    />
                  </span>
                )}
                {step.detail && <span className={styles.detail}>{step.detail}</span>}
              </motion.div>
            );
          })}
        </div>
      </div>

      <div className={styles.panel} aria-label="Source of the failing contract" role="group">
        <div className={styles.panelHeader}>
          <span>src/lib.rs</span>
          <AnimatePresence>
            {done && (
              <motion.button
                type="button"
                className={styles.replay}
                onClick={() => setRun((r) => r + 1)}
                aria-label="Replay the animation"
                initial={reduce ? false : { opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: duration.fast, ease: ease.out }}
              >
                <RotateCcw size={12} /> Replay
              </motion.button>
            )}
          </AnimatePresence>
        </div>
        <pre ref={sourceBox} className={styles.source}>
          {replaying && !reduce && (
            <motion.span
              key={`scan-${run}`}
              className={styles.scan}
              aria-hidden="true"
              initial={{ y: 0, opacity: 0 }}
              animate={{ y: scanTo, opacity: [0, 1, 1] }}
              transition={{ duration: REPLAY_MS / 1000, ease: ease.inOut }}
            />
          )}
          {SOURCE.map((line, i) => {
            const trap = i === TRAP_INDEX && phase >= 4;
            return (
              <div
                key={i}
                ref={i === TRAP_INDEX ? trapLine : undefined}
                className={styles.srcLine}
                data-trap={trap || undefined}
              >
                <span className={styles.gutter}>
                  {trap ? <span className={styles.trapMark}>▶</span> : null}
                  {FIRST_LINE + i}
                </span>
                <code>{line}</code>
                {trap && !reduce && (
                  <motion.span
                    key={run}
                    className={styles.trapFlash}
                    initial={{ opacity: 0.55 }}
                    animate={{ opacity: 0 }}
                    transition={{ duration: 0.9, ease: ease.out }}
                    aria-hidden="true"
                  />
                )}
              </div>
            );
          })}
        </pre>
        <div className={styles.hint} data-visible={done || undefined}>
          Suggestion: <code>from</code> holds less than <code>amount</code>. Check the balance or the
          token&apos;s decimals before calling <code>transfer</code>.
        </div>
      </div>

      {link && done && (
        <svg
          className={styles.link}
          width={link.w}
          height={link.h}
          viewBox={`0 0 ${link.w} ${link.h}`}
          aria-hidden="true"
        >
          <motion.path
            key={`link-${run}`}
            d={link.d}
            fill="none"
            className={styles.linkPath}
            initial={reduce ? false : { pathLength: 0, opacity: 0 }}
            animate={{ pathLength: 1, opacity: 1 }}
            transition={{ duration: 0.55, ease: ease.inOut }}
          />
          <circle cx={link.x1} cy={link.y1} r={3} className={styles.linkDot} />
          <motion.circle
            key={`dot-${run}`}
            cx={link.x2}
            cy={link.y2}
            r={3.5}
            className={styles.linkDotEnd}
            initial={reduce ? false : { scale: 0 }}
            animate={{ scale: [0, 1.8, 1] }}
            transition={{ duration: 0.45, ease: ease.out, delay: reduce ? 0 : 0.5 }}
            style={{ transformOrigin: `${link.x2}px ${link.y2}px` }}
          />
        </svg>
      )}
    </div>
  );
}
