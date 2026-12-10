// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import React, { useRef } from 'react';
import { motion, useScroll, useTransform, type MotionValue } from 'motion/react';
import { useReducedMotionSafe } from '@/lib/useReducedMotionSafe';
import styles from './Pipeline.module.css';

// The four stages of `erst debug`, in order. Numbered because the order is real.
const STAGES = [
  { title: 'Fetch', body: 'Envelope, result meta and the exact ledger entries the transaction touched, from any Soroban RPC.' },
  { title: 'Replay', body: 'Re-execute it in erst-sim, a local soroban-env-host, against that state. No lumens spent.' },
  { title: 'Decode', body: 'Turn host errors, diagnostic events and budget usage into a readable trace.' },
  { title: 'Map', body: 'Follow the failing WASM instruction back to the Rust line, using the contract’s debug info.' },
];

function Node({ i, progress, reduce }: { i: number; progress: MotionValue<number>; reduce: boolean }) {
  const at = (i + 0.5) / STAGES.length;
  const lit = useTransform(progress, [at - 0.04, at], [0, 1]);
  const scale = useTransform(progress, [at - 0.04, at, at + 0.06], [1, 1.6, 1]);
  return (
    <span className={styles.node} style={{ left: `${at * 100}%` }}>
      <motion.span className={styles.nodeLit} style={reduce ? { opacity: 1 } : { opacity: lit, scale }} />
    </span>
  );
}

function Stage({ i, progress, reduce }: { i: number; progress: MotionValue<number>; reduce: boolean }) {
  const at = (i + 0.5) / STAGES.length;
  const opacity = useTransform(progress, [at - 0.12, at], [0.35, 1]);
  const stage = STAGES[i];
  return (
    <motion.li className={styles.stage} style={reduce ? undefined : { opacity }}>
      <span className={styles.index}>{String(i + 1).padStart(2, '0')}</span>
      <h3>{stage.title}</h3>
      <p>{stage.body}</p>
    </motion.li>
  );
}

export default function Pipeline() {
  const ref = useRef<HTMLOListElement>(null);
  const reduce = useReducedMotionSafe();
  const { scrollYProgress } = useScroll({ target: ref, offset: ['start 85%', 'end 55%'] });
  // The packet moves along the rail; translateX on a full-width wrapper keeps
  // it on the compositor instead of animating left.
  const packetX = useTransform(scrollYProgress, (v) => `${Math.min(1, Math.max(0, v)) * 100}%`);

  return (
    <div className={styles.wrap}>
      <div className={styles.railWrap} aria-hidden="true">
        <div className={styles.rail}>
          <motion.div className={styles.railFill} style={reduce ? { scaleX: 1 } : { scaleX: scrollYProgress }} />
        </div>
        {STAGES.map((s, i) => (
          <Node key={s.title} i={i} progress={scrollYProgress} reduce={reduce} />
        ))}
        {/* Always rendered so server and client markup match; CSS hides it
            under reduced motion. */}
        <motion.div className={styles.packetTrack} style={{ x: packetX }}>
          <span className={styles.packet} />
        </motion.div>
      </div>
      <ol ref={ref} className={styles.list}>
        {STAGES.map((s, i) => (
          <Stage key={s.title} i={i} progress={scrollYProgress} reduce={reduce} />
        ))}
      </ol>
    </div>
  );
}
