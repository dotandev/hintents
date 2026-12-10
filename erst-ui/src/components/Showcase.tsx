// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useInView, useScroll } from 'motion/react';
import { useReducedMotionSafe } from '@/lib/useReducedMotionSafe';
import { duration, ease } from '@/lib/motion';
import { trackSpotlight } from '@/lib/spotlight';
import styles from './Showcase.module.css';

// Each feature is shown as the artifact it produces. On wide screens the
// stories scroll on the left while one pinned viewer on the right swaps to the
// active story's artifact; on narrow screens each story carries its own.

type Tone = 'cmd' | 'ok' | 'err' | 'muted' | 'hint' | undefined;
type Line = { text: string; tone?: Tone };

type Flame = { label: string; depth: number; start: number; width: number; hot?: boolean };

interface Feature {
  id: string;
  title: string;
  body: string;
  command: string;
  file: string;
  lines?: Line[];
  flame?: Flame[];
}

const FEATURES: Feature[] = [
  {
    id: 'trace',
    title: 'Read the trace, not a hex code.',
    body: 'Every host call, storage read and auth check in order, with budget usage, ending at the exact frame that trapped.',
    command: 'erst debug <tx>',
    file: 'trace',
    lines: [
      { text: '▾ invoke  CAQ…7XK.transfer(from, to, 500_0000000)' },
      { text: '  ▾ require_auth  GBX…Q2M', tone: 'muted' },
      { text: '    \u2713 authorized', tone: 'ok' },
      { text: '  ▾ get_contract_data  Balance(GBX…Q2M)', tone: 'muted' },
      { text: '    = 320_0000000', tone: 'muted' },
      { text: '  \u2717 panic  Error(Contract, #3)  src/lib.rs:42', tone: 'err' },
      { text: 'budget  cpu 2.31M / 100M   mem 412 KB', tone: 'hint' },
    ],
  },
  {
    id: 'auth',
    title: 'See which signature is missing.',
    body: 'Multi-sig thresholds and Soroban auth trees, resolved against the account’s real signers and weights.',
    command: 'erst auth-debug <tx> --detailed',
    file: 'auth',
    lines: [
      { text: 'account   GDQ…P4L   medium threshold = 3' },
      { text: '\u2713 GDQ…P4L   weight 1   signed', tone: 'ok' },
      { text: '\u2713 GBK…7RA   weight 1   signed', tone: 'ok' },
      { text: '\u2717 GCZ…E2W   weight 1   missing', tone: 'err' },
      { text: '' },
      { text: 'result    2 of 3, one signature short', tone: 'hint' },
    ],
  },
  {
    id: 'agents',
    title: 'Give your AI agent a real debugger.',
    body: 'erst mcp serves replay, explain, auth analysis, XDR decoding and audit verification as Model Context Protocol tools, so agents work from a replay instead of guessing.',
    command: 'erst mcp',
    file: 'mcp',
    lines: [
      { text: '→ tools/call explain_transaction', tone: 'cmd' },
      { text: '  { "hash": "7b3c…e91f", "network": "testnet" }', tone: 'muted' },
      { text: '' },
      { text: '← transfer failed: `from` holds 320 tokens and', tone: 'ok' },
      { text: '  tried to send 500. Contract error #3' },
      { text: '  (InsufficientBalance) at src/lib.rs:42.' },
    ],
  },
  {
    id: 'audit',
    title: 'Audit logs that outlast Ed25519.',
    body: 'Co-sign every debug session with ML-DSA-65 (FIPS 204) next to Ed25519. --require-pq rejects anything that is not quantum-resistant.',
    command: 'erst audit:verify --require-pq',
    file: 'audit',
    lines: [
      { text: '$ erst audit:verify --require-pq signed.json', tone: 'cmd' },
      { text: 'trace hash            valid', tone: 'ok' },
      { text: 'ed25519 signature     valid', tone: 'ok' },
      { text: 'ml-dsa-65 signature   valid', tone: 'ok' },
      { text: 'result                OK', tone: 'hint' },
    ],
  },
  {
    id: 'profile',
    title: 'Find where the budget goes.',
    body: 'Interactive flamegraphs of CPU instructions and memory per host call, with an optimization advisor that points at the expensive frames.',
    command: 'erst debug <tx> --profile',
    file: 'flamegraph',
    flame: [
      { label: 'transfer', depth: 0, start: 0, width: 100 },
      { label: 'require_auth', depth: 1, start: 0, width: 22 },
      { label: 'read_balance', depth: 1, start: 22, width: 30 },
      { label: 'write_balance', depth: 1, start: 52, width: 46, hot: true },
      { label: 'ed25519', depth: 2, start: 2, width: 17 },
      { label: 'get_data', depth: 2, start: 24, width: 25 },
      { label: 'put_data + bump_ttl', depth: 2, start: 54, width: 42, hot: true },
    ],
  },
];

function Artifact({ feature, play, reduce }: { feature: Feature; play: boolean; reduce: boolean }) {
  return (
    <>
      {feature.lines && (
        <motion.div
          className={styles.lines}
          initial="hidden"
          animate={play ? 'show' : 'hidden'}
          variants={{ show: { transition: { staggerChildren: reduce ? 0 : 0.08, delayChildren: 0.05 } } }}
        >
          {feature.lines.map((line, i) => (
            <motion.div
              key={i}
              className={styles.line}
              data-tone={line.tone}
              variants={{
                hidden: reduce ? { opacity: 1 } : { opacity: 0, transform: 'translateX(-8px)' },
                show: { opacity: 1, transform: 'translateX(0px)' },
              }}
              transition={{ duration: duration.fast, ease: ease.out }}
            >
              {line.text || '\u00a0'}
            </motion.div>
          ))}
        </motion.div>
      )}
      {feature.flame && (
        <div className={styles.flame}>
          {feature.flame.map((f, i) => (
            <motion.div
              key={f.label}
              className={styles.flameBar}
              data-hot={f.hot || undefined}
              style={{ left: `${f.start}%`, width: `${f.width}%`, bottom: `${f.depth * 2.1}rem` }}
              initial={reduce ? false : { scaleX: 0, opacity: 0 }}
              animate={play ? { scaleX: 1, opacity: 1 } : undefined}
              transition={{ duration: 0.5, ease: ease.out, delay: reduce ? 0 : f.depth * 0.18 + i * 0.03 }}
            >
              <span>{f.label}</span>
            </motion.div>
          ))}
        </div>
      )}
    </>
  );
}

function Chapter({
  feature,
  index,
  onActive,
  active,
}: {
  feature: Feature;
  index: number;
  onActive: (i: number) => void;
  active: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotionSafe();
  const centered = useInView(ref, { margin: '-45% 0px -45% 0px' });
  const seen = useInView(ref, { once: true, margin: '-15% 0px' });

  useEffect(() => {
    if (centered) onActive(index);
  }, [centered, index, onActive]);

  return (
    <div ref={ref} id={`feature-${feature.id}`} className={styles.chapter} data-active={active || undefined}>
      <div className={styles.copy}>
        <span className={styles.chapterIndex}>{String(index + 1).padStart(2, '0')}</span>
        <h3>{feature.title}</h3>
        <p>{feature.body}</p>
        <code className={styles.command}>{feature.command}</code>
      </div>
      {/* Narrow screens: the artifact sits under its story. */}
      <div className={`${styles.artifact} ${styles.inlineArtifact}`} role="img" aria-label={`Example ${feature.file} output`}>
        <div className={styles.artifactHeader}>
          <span>{feature.file}</span>
        </div>
        <Artifact feature={feature} play={seen} reduce={reduce} />
      </div>
    </div>
  );
}

export default function Showcase() {
  const reduce = useReducedMotionSafe();
  const [active, setActive] = useState(0);
  const layout = useRef<HTMLDivElement>(null);
  const { scrollYProgress } = useScroll({ target: layout, offset: ['start center', 'end center'] });
  const feature = FEATURES[active];

  const jump = (i: number) => {
    document
      .getElementById(`feature-${FEATURES[i].id}`)
      ?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
  };

  return (
    <div ref={layout} className={styles.layout}>
      <div className={styles.chapters}>
        {FEATURES.map((f, i) => (
          <Chapter key={f.id} feature={f} index={i} onActive={setActive} active={i === active} />
        ))}
      </div>

      {/* Wide screens: one pinned viewer that follows the active story. */}
      <div className={styles.viewerCol} aria-hidden="true">
        <div className={styles.viewer} onPointerMove={trackSpotlight}>
          <div className={styles.viewerTabs}>
            {FEATURES.map((f, i) => (
              <button
                key={f.id}
                type="button"
                tabIndex={-1}
                className={styles.viewerTab}
                data-active={i === active || undefined}
                onClick={() => jump(i)}
              >
                {i === active && (
                  <motion.span
                    layoutId="showcase-tab"
                    className={styles.viewerTabBg}
                    transition={{ duration: reduce ? 0 : 0.3, ease: ease.out }}
                  />
                )}
                <span>{f.file}</span>
              </button>
            ))}
          </div>
          <motion.div className={styles.viewerProgress} style={{ scaleX: scrollYProgress }} />
          <div className={styles.viewerBody}>
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={feature.id}
                initial={reduce ? { opacity: 0 } : { opacity: 0, filter: 'blur(6px)', transform: 'translateY(12px) scale(0.98)' }}
                animate={{ opacity: 1, filter: 'blur(0px)', transform: 'translateY(0px) scale(1)' }}
                exit={reduce ? { opacity: 0 } : { opacity: 0, filter: 'blur(4px)', transform: 'translateY(-10px) scale(0.99)' }}
                transition={{ duration: reduce ? duration.fast : 0.3, ease: ease.out }}
              >
                <Artifact feature={feature} play reduce={reduce} />
              </motion.div>
            </AnimatePresence>
          </div>
          <div className={styles.viewerFooter}>
            <span>{feature.command}</span>
            <span>
              {String(active + 1).padStart(2, '0')} / {String(FEATURES.length).padStart(2, '0')}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
