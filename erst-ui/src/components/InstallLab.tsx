// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { useReducedMotionSafe } from '@/lib/useReducedMotionSafe';
import { Check, Copy, Laptop, Monitor, Play, RotateCcw, Terminal } from 'lucide-react';
import { duration, ease } from '@/lib/motion';
import styles from './InstallLab.module.css';

// Install, made hands-on: pick your OS (detected on load) and a method, watch a
// simulated run, then tick off the first five minutes as you copy each step.

type Os = 'macos' | 'linux' | 'windows';
type Tone = 'cmd' | 'ok' | 'muted' | 'warn' | undefined;

interface Method {
  id: string;
  name: string;
  blurb: string;
  os: Os[];
  badge?: { text: string; tone: 'accent' | 'warn' };
  commands: string[];
  output: (os: Os) => { text: string; tone?: Tone }[];
  link?: { href: string; label: string };
}

const REPO = 'https://github.com/dotandev/hintents';
const SCRIPT = 'curl -fsSL https://raw.githubusercontent.com/dotandev/hintents/main/install.sh | sh';
const platform = (os: Os) => (os === 'linux' ? 'linux/amd64' : 'darwin/arm64');

const METHODS: Method[] = [
  {
    id: 'script',
    name: 'Install script',
    blurb: 'Both binaries, checksum-verified, no sudo.',
    os: ['macos', 'linux'],
    badge: { text: 'Recommended', tone: 'accent' },
    commands: [SCRIPT],
    output: (os) => [
      { text: `Downloading Erstt latest for ${platform(os)}...` },
      { text: '# checked against the release SHA256SUMS', tone: 'muted' },
      { text: 'Installed erst and erst-sim to /usr/local/bin', tone: 'ok' },
      { text: 'erst version 0.1.0', tone: 'ok' },
      { text: 'Next: erst doctor', tone: 'muted' },
    ],
  },
  {
    id: 'brew',
    name: 'Homebrew',
    blurb: 'The repository is its own tap.',
    os: ['macos', 'linux'],
    commands: ['brew tap dotandev/hintents https://github.com/dotandev/hintents', 'brew install erst'],
    output: () => [
      { text: '==> Tapping dotandev/hintents', tone: 'muted' },
      { text: '==> Installing erst from dotandev/hintents', tone: 'muted' },
      { text: 'installed erst and erst-sim', tone: 'ok' },
    ],
  },
  {
    id: 'windows',
    name: 'Windows zip',
    blurb: 'Prebuilt erst.exe and erst-sim.exe. Experimental.',
    os: ['windows'],
    badge: { text: 'Experimental', tone: 'warn' },
    commands: ['# Download and unzip, then add the folder to PATH'],
    output: () => [
      { text: 'erst_windows_amd64.zip', tone: 'muted' },
      { text: '  erst.exe  erst-sim.exe  LICENSE  README.md', tone: 'muted' },
    ],
    link: { href: `${REPO}/releases/latest/download/erst_windows_amd64.zip`, label: 'Download the zip' },
  },
  {
    id: 'docker',
    name: 'Docker',
    blurb: 'Multi-arch image with both binaries.',
    os: ['macos', 'linux', 'windows'],
    badge: { text: 'Next release', tone: 'warn' },
    commands: [
      'docker run --rm -v "$PWD:/work" ghcr.io/dotandev/hintents:latest debug <tx-hash> --network testnet',
    ],
    output: () => [
      { text: '# The image publishes with the next release.', tone: 'warn' },
      { text: '# Until then, use the install script or the zip.', tone: 'muted' },
    ],
  },
  {
    id: 'go',
    name: 'go install + cargo',
    blurb: 'Build both from source with your toolchains.',
    os: ['macos', 'linux', 'windows'],
    commands: [
      'go install github.com/dotandev/hintents/cmd/erst@latest',
      'cargo install --git https://github.com/dotandev/hintents erst-sim',
    ],
    output: () => [
      { text: '# needs Go 1.26+ and Rust 1.88+', tone: 'muted' },
      { text: 'installed erst to ~/go/bin and erst-sim to ~/.cargo/bin', tone: 'ok' },
    ],
  },
];

const OS_LABEL: Record<Os, string> = { macos: 'macOS', linux: 'Linux', windows: 'Windows' };
const OS_ICON: Record<Os, React.ElementType> = { macos: Laptop, linux: Terminal, windows: Monitor };

const STEPS = [
  { id: 'install', title: 'Install', hint: 'Copy the command above', command: '' },
  { id: 'doctor', title: 'Check your setup', hint: 'Finds the simulator and your toolchain', command: 'erst doctor' },
  {
    id: 'debug',
    title: 'Debug a failed transaction',
    hint: 'Any testnet or mainnet hash',
    command: 'erst debug <tx-hash> --network testnet',
  },
  { id: 'mcp', title: 'Connect your AI agent', hint: 'Prints the config for your MCP client', command: 'erst mcp --print-config' },
];

const STORE_KEY = 'erst-install-steps';

function detectOs(): Os {
  if (typeof navigator === 'undefined') return 'macos';
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const p = (nav.userAgentData?.platform || navigator.platform || navigator.userAgent).toLowerCase();
  if (p.includes('win')) return 'windows';
  if (p.includes('linux') || p.includes('x11')) return 'linux';
  return 'macos';
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export default function InstallLab() {
  const reduce = useReducedMotionSafe();
  const [os, setOs] = useState<Os>('macos');
  const [detected, setDetected] = useState<Os | null>(null);
  const [methodId, setMethodId] = useState('script');
  const [run, setRun] = useState(0);
  const [shown, setShown] = useState(-1); // -1 = idle, otherwise number of output lines revealed
  const [copied, setCopied] = useState<string | null>(null);
  const [done, setDone] = useState<Record<string, boolean>>({});
  const copyTimer = useRef<ReturnType<typeof setTimeout>>();

  // Detect OS and restore progress after mount, so server and client agree.
  useEffect(() => {
    const d = detectOs();
    setDetected(d);
    setOs(d);
    setMethodId(d === 'windows' ? 'windows' : 'script');
    try {
      const saved = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
      if (saved && typeof saved === 'object') setDone(saved);
    } catch {
      /* storage unavailable */
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(done));
    } catch {
      /* storage unavailable */
    }
  }, [done]);

  useEffect(() => () => clearTimeout(copyTimer.current), []);

  const methods = METHODS.filter((m) => m.os.includes(os));
  const method = methods.find((m) => m.id === methodId) ?? methods[0];
  const output = method.output(os);

  const chooseOs = (next: Os) => {
    setOs(next);
    const first = METHODS.find((m) => m.os.includes(next));
    if (!METHODS.find((m) => m.id === methodId)?.os.includes(next) && first) setMethodId(first.id);
    setShown(-1);
  };

  const chooseMethod = (id: string) => {
    setMethodId(id);
    setShown(-1);
  };

  // Simulated run: reveal output lines one by one.
  useEffect(() => {
    if (run === 0) return;
    if (reduce) {
      setShown(output.length);
      return;
    }
    setShown(0);
    const timers = output.map((_, i) => setTimeout(() => setShown(i + 1), 450 + i * 380));
    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run]);

  const flash = (key: string) => {
    setCopied(key);
    clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopied(null), 1600);
  };

  const copyInstall = async () => {
    const text = method.commands.filter((c) => !c.startsWith('#')).join('\n');
    if (text && (await copyText(text))) {
      flash('install');
      setDone((d) => ({ ...d, install: true }));
    }
  };

  const copyStep = async (id: string, command: string) => {
    if (await copyText(command)) {
      flash(id);
      setDone((d) => ({ ...d, [id]: true }));
    }
  };

  const toggle = useCallback((id: string) => setDone((d) => ({ ...d, [id]: !d[id] })), []);

  const count = STEPS.filter((s) => done[s.id]).length;
  const allDone = count === STEPS.length;
  const running = shown >= 0 && shown < output.length;

  return (
    <div className={styles.lab}>
      <div className={styles.osRow} role="radiogroup" aria-label="Operating system">
        {(Object.keys(OS_LABEL) as Os[]).map((o) => {
          const Icon = OS_ICON[o];
          return (
            <button
              key={o}
              type="button"
              role="radio"
              aria-checked={os === o}
              className={styles.osChip}
              onClick={() => chooseOs(o)}
            >
              {os === o && (
                <motion.span
                  layoutId="install-os"
                  className={styles.osChipBg}
                  transition={{ duration: reduce ? 0 : 0.3, ease: ease.out }}
                />
              )}
              <Icon size={14} />
              <span>{OS_LABEL[o]}</span>
              {detected === o && <span className={styles.detected}>detected</span>}
            </button>
          );
        })}
      </div>

      <div className={styles.grid}>
        <div className={styles.methods} role="radiogroup" aria-label="Install method">
          {methods.map((m) => (
            <button
              key={m.id}
              type="button"
              role="radio"
              aria-checked={m.id === method.id}
              className={styles.method}
              onClick={() => chooseMethod(m.id)}
            >
              <span className={styles.radio} aria-hidden="true">
                {m.id === method.id && (
                  <motion.span
                    layoutId="install-radio"
                    className={styles.radioDot}
                    transition={{ duration: reduce ? 0 : 0.25, ease: ease.out }}
                  />
                )}
              </span>
              <span className={styles.methodText}>
                <span className={styles.methodName}>
                  {m.name}
                  {m.badge && (
                    <span className={styles.badge} data-tone={m.badge.tone}>
                      {m.badge.text}
                    </span>
                  )}
                </span>
                <span className={styles.methodBlurb}>{m.blurb}</span>
              </span>
            </button>
          ))}
        </div>

        <div className={styles.terminal}>
          <div className={styles.termHeader}>
            <span className={styles.dots} aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span className={styles.termTitle}>{method.name.toLowerCase()}</span>
            <span className={styles.simulated}>{shown >= 0 ? 'simulated run' : ''}</span>
            <div className={styles.termActions}>
              {method.link ? (
                <a className={styles.termButton} href={method.link.href}>
                  {method.link.label}
                </a>
              ) : (
                <button type="button" className={styles.termButton} onClick={copyInstall} aria-label="Copy install command">
                  {copied === 'install' ? <Check size={13} /> : <Copy size={13} />}
                  {copied === 'install' ? 'Copied' : 'Copy'}
                </button>
              )}
              <button
                type="button"
                className={`${styles.termButton} ${styles.runButton}`}
                onClick={() => setRun((r) => r + 1)}
                disabled={running}
                aria-label="Play a simulated install"
              >
                {shown >= output.length ? <RotateCcw size={13} /> : <Play size={13} />}
                {shown >= output.length ? 'Replay' : 'Try it'}
              </button>
            </div>
          </div>
          <div className={styles.termBody} aria-live="polite">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={`${os}-${method.id}`}
                initial={{ opacity: 0, transform: reduce ? 'none' : 'translateY(6px)' }}
                animate={{ opacity: 1, transform: 'translateY(0px)' }}
                exit={{ opacity: 0 }}
                transition={{ duration: duration.fast, ease: ease.out }}
              >
                {method.commands.map((c) => (
                  <div key={c} className={styles.termLine} data-tone={c.startsWith('#') ? 'muted' : 'cmd'}>
                    {!c.startsWith('#') && <span className={styles.prompt}>$</span>}
                    {c}
                  </div>
                ))}
                {output.slice(0, Math.max(0, shown)).map((l, i) => (
                  <motion.div
                    key={`${run}-${i}`}
                    className={styles.termLine}
                    data-tone={l.tone}
                    initial={reduce ? false : { opacity: 0, transform: 'translateX(-6px)' }}
                    animate={{ opacity: 1, transform: 'translateX(0px)' }}
                    transition={{ duration: duration.fast, ease: ease.out }}
                  >
                    {l.text}
                  </motion.div>
                ))}
                {running && (
                  <div className={styles.termLine} data-tone="muted">
                    <span className={styles.spinner} aria-hidden="true" />
                  </div>
                )}
                {shown < 0 && (
                  <div className={styles.idleHint}>Press Try it to watch a simulated run. Nothing is installed.</div>
                )}
              </motion.div>
            </AnimatePresence>
          </div>
        </div>
      </div>

      <div className={styles.checklist} data-complete={allDone || undefined}>
        <div className={styles.checkHead}>
          <div>
            <h3>Your first five minutes</h3>
            <p>Copy a step to tick it off. Progress stays in this browser.</p>
          </div>
          <div className={styles.score}>
            <span className={styles.scoreText}>
              {count} of {STEPS.length}
            </span>
            <span className={styles.scoreBar}>
              <motion.span
                className={styles.scoreFill}
                animate={{ scaleX: count / STEPS.length }}
                transition={{ duration: reduce ? 0 : 0.5, ease: ease.out }}
              />
            </span>
            <AnimatePresence>
              {allDone && !reduce && (
                <span className={styles.burst} aria-hidden="true">
                  {Array.from({ length: 14 }).map((_, i) => {
                    const a = (i / 14) * Math.PI * 2;
                    return (
                      <motion.i
                        key={i}
                        initial={{ x: 0, y: 0, opacity: 1, scale: 1 }}
                        animate={{ x: Math.cos(a) * 46, y: Math.sin(a) * 30, opacity: 0, scale: 0.4 }}
                        transition={{ duration: 0.8, ease: ease.out }}
                      />
                    );
                  })}
                </span>
              )}
            </AnimatePresence>
          </div>
        </div>

        <ol className={styles.steps}>
          {STEPS.map((s, i) => {
            const command = s.id === 'install' ? method.commands.filter((c) => !c.startsWith('#')).join(' && ') : s.command;
            const isDone = !!done[s.id];
            return (
              <li key={s.id} className={styles.step} data-done={isDone || undefined}>
                <button
                  type="button"
                  className={styles.check}
                  onClick={() => toggle(s.id)}
                  aria-pressed={isDone}
                  aria-label={`${s.title}: mark as ${isDone ? 'not done' : 'done'}`}
                >
                  <AnimatePresence initial={false}>
                    {isDone ? (
                      <motion.span
                        key="tick"
                        initial={reduce ? false : { scale: 0, rotate: -30 }}
                        animate={{ scale: 1, rotate: 0 }}
                        exit={{ scale: 0 }}
                        transition={{ type: 'spring', stiffness: 500, damping: 22 }}
                        className={styles.tick}
                      >
                        <Check size={13} strokeWidth={3} />
                      </motion.span>
                    ) : (
                      <span className={styles.stepNum}>{i + 1}</span>
                    )}
                  </AnimatePresence>
                </button>
                <div className={styles.stepText}>
                  <span className={styles.stepTitle}>{s.title}</span>
                  <span className={styles.stepHint}>{s.hint}</span>
                </div>
                {command ? (
                  <button
                    type="button"
                    className={styles.stepCmd}
                    onClick={() => copyStep(s.id, command)}
                    aria-label={`Copy: ${command}`}
                  >
                    <code>{command}</code>
                    {copied === s.id ? <Check size={13} /> : <Copy size={13} />}
                  </button>
                ) : (
                  <span className={styles.stepCmdEmpty}>{method.link ? method.link.label : 'Pick a method above'}</span>
                )}
              </li>
            );
          })}
        </ol>

        <AnimatePresence>
          {allDone && (
            <motion.p
              className={styles.doneNote}
              initial={reduce ? false : { opacity: 0, transform: 'translateY(6px)' }}
              animate={{ opacity: 1, transform: 'translateY(0px)' }}
              exit={{ opacity: 0 }}
              transition={{ duration: duration.base, ease: ease.out }}
            >
              You&apos;re set up. Point it at a failing testnet transaction and see what Erstt finds.
            </motion.p>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
