// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Check, Copy, Laptop, LockOpen, ShieldCheck } from 'lucide-react';
import { duration, ease } from '@/lib/motion';
import styles from './HeroInstall.module.css';

// The hero's install bar: one-line install with a curl / Homebrew switch,
// syntax-coloured so the command reads at a glance, plus trust badges.

const VARIANTS = [
  {
    id: 'curl',
    label: 'curl',
    command: 'curl -fsSL https://raw.githubusercontent.com/dotandev/hintents/main/install.sh | sh',
  },
  {
    id: 'brew',
    label: 'Homebrew',
    command: 'brew tap dotandev/hintents https://github.com/dotandev/hintents && brew install erst',
  },
] as const;

type State = 'idle' | 'copied' | 'failed';

/** Colour the command: program names, flags, URLs and shell operators. */
function Tokens({ command }: { command: string }) {
  const parts = command.split(/(\s+)/);
  let expectProgram = true;
  return (
    <>
      {parts.map((p, i) => {
        if (/^\s+$/.test(p)) return p;
        let kind = 'arg';
        if (p === '|' || p === '&&') {
          kind = 'op';
          expectProgram = true;
        } else if (expectProgram) {
          kind = 'prog';
          expectProgram = false;
        } else if (p.startsWith('-')) {
          kind = 'flag';
        } else if (p.startsWith('http')) {
          kind = 'url';
        }
        return (
          <span key={i} data-tok={kind}>
            {p}
          </span>
        );
      })}
    </>
  );
}

export default function HeroInstall() {
  const [variant, setVariant] = useState<(typeof VARIANTS)[number]['id']>('curl');
  const [state, setState] = useState<State>('idle');
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const current = VARIANTS.find((v) => v.id === variant) ?? VARIANTS[0];

  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(current.command);
      setState('copied');
    } catch {
      setState('failed');
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState('idle'), 1800);
  };

  return (
    <div className={styles.wrap}>
      <div className={styles.bar} data-state={state}>
        <div className={styles.switch} role="radiogroup" aria-label="Install with">
          {VARIANTS.map((v) => (
            <button
              key={v.id}
              type="button"
              role="radio"
              aria-checked={variant === v.id}
              className={styles.switchItem}
              onClick={() => {
                setVariant(v.id);
                setState('idle');
              }}
            >
              {variant === v.id && (
                <motion.span layoutId="hero-install-switch" className={styles.switchBg} transition={{ duration: 0.25, ease: ease.out }} />
              )}
              <span>{v.label}</span>
            </button>
          ))}
        </div>

        <div className={styles.commandWrap}>
          <AnimatePresence mode="wait" initial={false}>
            <motion.code
              key={current.id}
              className={styles.command}
              initial={{ opacity: 0, transform: 'translateY(6px)' }}
              animate={{ opacity: 1, transform: 'translateY(0px)' }}
              exit={{ opacity: 0, transform: 'translateY(-6px)' }}
              transition={{ duration: duration.fast, ease: ease.out }}
              tabIndex={0}
              aria-label={current.command}
            >
              <span className={styles.prompt} aria-hidden="true">
                $
              </span>
              <Tokens command={current.command} />
            </motion.code>
          </AnimatePresence>
        </div>

        <button type="button" className={styles.copy} onClick={copy} data-state={state} aria-label="Copy install command">
          <AnimatePresence mode="wait" initial={false}>
            <motion.span
              key={state}
              className={styles.copyInner}
              initial={{ opacity: 0, transform: 'scale(0.8)' }}
              animate={{ opacity: 1, transform: 'scale(1)' }}
              exit={{ opacity: 0, transform: 'scale(0.8)' }}
              transition={{ duration: duration.fast, ease: ease.out }}
            >
              {state === 'copied' ? <Check size={15} strokeWidth={2.5} /> : <Copy size={15} />}
              <span>{state === 'copied' ? 'Copied' : state === 'failed' ? 'Select it' : 'Copy'}</span>
            </motion.span>
          </AnimatePresence>
        </button>
      </div>

      <ul className={styles.badges}>
        <li>
          <Laptop size={13} /> macOS and Linux
        </li>
        <li>
          <ShieldCheck size={13} /> Checksum-verified
        </li>
        <li>
          <LockOpen size={13} /> No sudo
        </li>
        <li className={styles.next}>
          then run <code>erst doctor</code>
        </li>
      </ul>

      <span className={styles.srOnly} role="status" aria-live="polite">
        {state === 'copied' ? 'Install command copied' : state === 'failed' ? 'Copy failed; select the command and copy it' : ''}
      </span>
    </div>
  );
}
