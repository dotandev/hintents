// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { motion, useMotionValue, useMotionValueEvent, useScroll } from 'motion/react';
import { useReducedMotionSafe } from '@/lib/useReducedMotionSafe';
import { ArrowUpRight, Flag } from 'lucide-react';
import { duration, ease } from '@/lib/motion';
import { trackSpotlight } from '@/lib/spotlight';
import styles from './Journey.module.css';

// Erst from first build to mainnet, drawn as a road. Stops alternate sides and
// the road switchbacks between them; it draws itself with scroll, a traveller
// rides it, and each stop lights up when the traveller reaches it.

type Status = 'live' | 'source' | 'dev';
type Tone = 'cmd' | 'ok' | 'err' | 'muted' | 'warn' | undefined;

interface Surface {
  name: string;
  status: Status;
  href: string;
}

interface Stage {
  id: string;
  label: string;
  title: string;
  body: string;
  surfaces: Surface[];
  file: string;
  lines: { text: string; tone?: Tone }[];
}

const STATUS_LABEL: Record<Status, string> = {
  live: 'Available',
  source: 'Source available',
  dev: 'In development',
};

const GH = 'https://github.com/dotandev/hintents';

const STAGES: Stage[] = [
  {
    id: 'write',
    label: 'Write',
    title: 'Start a contract in the browser.',
    body: 'The playground compiles a Soroban contract and runs it through the same simulator as the CLI. Nothing to install. In VS Code, the Erst extension adds breakpoints and a trace view.',
    surfaces: [
      { name: 'Playground', status: 'live', href: 'https://playground.erstt.xyz' },
      { name: 'VS Code extension', status: 'source', href: '#extension' },
    ],
    file: 'playground',
    lines: [
      { text: '#[contractimpl]', tone: 'muted' },
      { text: 'impl Token {' },
      { text: '    pub fn transfer(env: Env, from: Address, …) {' },
      { text: '        from.require_auth();' },
      { text: '' },
      { text: '▸ Run    compiled in 1.2 s', tone: 'cmd' },
      { text: '\u2713 transfer(alice, bob, 100)  ok', tone: 'ok' },
    ],
  },
  {
    id: 'test',
    label: 'Test',
    title: 'Test against real ledger state.',
    body: 'Replay your local WASM against mocked or imported ledger entries, turn a real transaction into a regression test, and rerun the whole suite after every change.',
    surfaces: [{ name: 'CLI', status: 'live', href: `${GH}#install` }],
    file: 'test',
    lines: [
      { text: '$ erst debug --wasm target/token.wasm \\', tone: 'cmd' },
      { text: '    --mock-ledger-manifest state.json', tone: 'cmd' },
      { text: '\u2713 transfer  ok   cpu 2.1M  mem 398 KB', tone: 'ok' },
      { text: '$ erst generate-test 7b3c…e91f', tone: 'cmd' },
      { text: '\u2713 wrote tests/regression_7b3c.rs', tone: 'ok' },
      { text: '$ erst regression-test', tone: 'cmd' },
      { text: '\u2713 24 passed  \u2717 0 failed', tone: 'ok' },
    ],
  },
  {
    id: 'deploy',
    label: 'Deploy',
    title: 'Know the cost before you ship.',
    body: 'Dry-run an unsubmitted envelope to see its resource fee, and replay a past transaction against your new WASM before upgrading a live contract. The packages explorer will publish verified source next to the deployed contract.',
    surfaces: [
      { name: 'CLI', status: 'live', href: `${GH}#install` },
      { name: 'Packages explorer', status: 'dev', href: `${GH}/tree/main/packages-explorer` },
    ],
    file: 'deploy',
    lines: [
      { text: '$ erst dry-run deploy.xdr --network testnet', tone: 'cmd' },
      { text: '  resource fee     ~ 84,210 stroops', tone: 'muted' },
      { text: '  instructions     ~ 3.9M of 100M', tone: 'muted' },
      { text: '$ erst simulate-upgrade 7b3c…e91f \\', tone: 'cmd' },
      { text: '    --new-wasm target/token_v2.wasm', tone: 'cmd' },
      { text: '\u2713 same result on v2, 6% fewer instructions', tone: 'ok' },
    ],
  },
  {
    id: 'debug',
    label: 'Debug',
    title: 'When it fails, see why.',
    body: 'Replay any failed transaction locally, map the trap to the Rust line, and analyse missing signatures. Your AI agent can do the same through erst mcp.',
    surfaces: [
      { name: 'CLI', status: 'live', href: `${GH}#install` },
      { name: 'MCP server', status: 'live', href: `${GH}/blob/main/docs/MCP.md` },
    ],
    file: 'debug',
    lines: [
      { text: '$ erst explain 7b3c…e91f', tone: 'cmd' },
      { text: '\u2717 Error(Contract, #3) InsufficientBalance', tone: 'err' },
      { text: '  at src/lib.rs:42 in transfer', tone: 'muted' },
      { text: '  from holds 320, tried to send 500', tone: 'muted' },
      { text: '$ erst auth-debug 7b3c…e91f', tone: 'cmd' },
      { text: '\u2717 2 of 3 weight, GCZ…E2W did not sign', tone: 'err' },
    ],
  },
  {
    id: 'audit',
    label: 'Audit',
    title: 'Keep a record that stays trustworthy.',
    body: 'Sign every debug session with Ed25519 and ML-DSA-65 (FIPS 204), so the audit trail still verifies after quantum computers can forge classical signatures.',
    surfaces: [{ name: 'CLI', status: 'live', href: `${GH}/blob/main/docs/QUANTUM.md` }],
    file: 'audit',
    lines: [
      { text: '$ erst audit:sign --payload-file run.json \\', tone: 'cmd' },
      { text: '    --pq-key pq.key > signed.json', tone: 'cmd' },
      { text: '$ erst audit:verify --require-pq signed.json', tone: 'cmd' },
      { text: '  ed25519 signature     valid', tone: 'ok' },
      { text: '  ml-dsa-65 signature   valid', tone: 'ok' },
      { text: '  result                OK', tone: 'ok' },
    ],
  },
];

type Pt = { x: number; y: number };
type Road = { d: string; w: number; h: number; stops: number[] };

/** Vertical S-curves through each point: a switchback road. */
function roadPath(pts: Pt[]) {
  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const k = (b.y - a.y) * 0.6;
    d += ` C ${a.x} ${a.y + k}, ${b.x} ${b.y - k}, ${b.x} ${b.y}`;
  }
  return d;
}

function centre(el: Element, origin: DOMRect): Pt {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2 - origin.left, y: r.top + r.height / 2 - origin.top };
}

function Stop({ stage, index, reached, current }: { stage: Stage; index: number; reached: boolean; current: boolean }) {
  const reduce = useReducedMotionSafe();
  return (
    <div className={styles.stop} data-side={index % 2 === 0 ? 'left' : 'right'} data-reached={reached || undefined}>
      <span className={styles.node} data-node="" data-current={current || undefined} aria-hidden="true">
        {String(index + 1).padStart(2, '0')}
      </span>
      <div className={styles.card} data-current={current || undefined} onPointerMove={trackSpotlight}>
        <div className={styles.cardHead}>
          <span className={styles.stageLabel}>{stage.label}</span>
        </div>
        <h3>{stage.title}</h3>
        <p>{stage.body}</p>
        <ul className={styles.surfaces}>
          {stage.surfaces.map((s) => (
            <li key={s.name}>
              <a
                href={s.href}
                target={s.href.startsWith('http') ? '_blank' : undefined}
                rel={s.href.startsWith('http') ? 'noopener noreferrer' : undefined}
                className={styles.surface}
              >
                <span>{s.name}</span>
                <span className={styles.status} data-status={s.status}>
                  {STATUS_LABEL[s.status]}
                </span>
                <ArrowUpRight size={13} className={styles.surfaceArrow} />
              </a>
            </li>
          ))}
        </ul>
        <div className={styles.preview} role="img" aria-label={`Example ${stage.file} output`}>
          <div className={styles.previewHeader}>
            <span className={styles.dots} aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span>{stage.file}</span>
            <span className={styles.example}>example output</span>
          </div>
          <motion.div
            className={styles.lines}
            initial="hidden"
            animate={reached ? 'show' : 'hidden'}
            variants={{ show: { transition: { staggerChildren: reduce ? 0 : 0.07, delayChildren: 0.15 } } }}
          >
            {stage.lines.map((l, i) => (
              <motion.div
                key={i}
                className={styles.line}
                data-tone={l.tone}
                variants={{
                  hidden: { opacity: reduce ? 1 : 0.12 },
                  show: { opacity: 1 },
                }}
                transition={{ duration: duration.fast, ease: ease.out }}
              >
                {l.text || '\u00a0'}
              </motion.div>
            ))}
          </motion.div>
        </div>
      </div>
    </div>
  );
}

export default function Journey() {
  const reduce = useReducedMotionSafe();
  const root = useRef<HTMLDivElement>(null);
  const pathRef = useRef<SVGPathElement>(null);
  const [road, setRoad] = useState<Road | null>(null);
  const [reached, setReached] = useState(0);
  const [finished, setFinished] = useState(false);
  const tx = useMotionValue(0);
  const ty = useMotionValue(0);
  const { scrollYProgress } = useScroll({ target: root, offset: ['start 70%', 'end 80%'] });

  const measure = useCallback(() => {
    const el = root.current;
    if (!el) return;
    const origin = el.getBoundingClientRect();
    const start = el.querySelector('[data-road-start]');
    const end = el.querySelector('[data-road-end]');
    const nodes = Array.from(el.querySelectorAll('[data-node]'));
    if (!start || !end || nodes.length === 0) return;
    const pts = [centre(start, origin), ...nodes.map((n) => centre(n, origin)), centre(end, origin)];
    setRoad({ d: roadPath(pts), w: origin.width, h: origin.height, stops: [] });
  }, []);

  useLayoutEffect(() => {
    measure();
    const el = root.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure]);

  // After the path renders, find how far along it each stop sits.
  useEffect(() => {
    const path = pathRef.current;
    const el = root.current;
    if (!road || !path || !el || road.stops.length) return;
    const total = path.getTotalLength();
    const origin = el.getBoundingClientRect();
    const nodes = Array.from(el.querySelectorAll('[data-node]')).map((n) => centre(n, origin));
    const samples = 600;
    const stops = nodes.map((p) => {
      let best = 0;
      let bestD = Infinity;
      for (let i = 0; i <= samples; i++) {
        const q = path.getPointAtLength((i / samples) * total);
        const dist = (q.x - p.x) ** 2 + (q.y - p.y) ** 2;
        if (dist < bestD) {
          bestD = dist;
          best = i / samples;
        }
      }
      return best;
    });
    setRoad({ ...road, stops });
  }, [road]);

  const place = useCallback(
    (v: number) => {
      const path = pathRef.current;
      if (!path || !road) return;
      const p = Math.min(1, Math.max(0, v));
      const pt = path.getPointAtLength(p * path.getTotalLength());
      tx.set(pt.x);
      ty.set(pt.y);
      const n = road.stops.filter((s) => p >= s - 0.005).length;
      setReached((r) => (r === n ? r : n));
      setFinished(p >= 0.995);
    },
    [road, tx, ty],
  );

  useMotionValueEvent(scrollYProgress, 'change', (v) => {
    if (!reduce) place(v);
  });

  useEffect(() => {
    if (reduce) {
      setReached(STAGES.length);
      setFinished(true);
    } else {
      place(scrollYProgress.get());
    }
  }, [reduce, road, place, scrollYProgress]);

  return (
    <div ref={root} className={styles.road}>
      {road && (
        <svg className={styles.svg} width={road.w} height={road.h} viewBox={`0 0 ${road.w} ${road.h}`} aria-hidden="true">
          <path d={road.d} className={styles.roadBase} />
          <path ref={pathRef} d={road.d} className={styles.roadGhost} />
          <motion.path d={road.d} className={styles.roadLit} style={{ pathLength: reduce ? 1 : scrollYProgress }} />
          {!reduce && (
            <motion.g style={{ x: tx, y: ty }} className={styles.traveller}>
              <circle r={14} className={styles.travellerHalo} />
              <circle r={6} className={styles.travellerCore} />
            </motion.g>
          )}
        </svg>
      )}

      <div className={styles.start}>
        <span className={styles.marker} data-road-start="">
          <span className={styles.markerDot} />
          erst init
        </span>
      </div>

      {STAGES.map((stage, i) => (
        <Stop key={stage.id} stage={stage} index={i} reached={i < reached} current={i === reached - 1 && !finished} />
      ))}

      <div className={styles.end}>
        <span className={styles.marker} data-road-end="" data-finished={finished || undefined}>
          <Flag size={14} />
          Mainnet
        </span>
      </div>
    </div>
  );
}
