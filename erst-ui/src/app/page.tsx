// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import React from 'react';
import Link from 'next/link';
import { ArrowRight, Bot, Bug, FlaskConical } from 'lucide-react';
import { MotionConfig, motion } from 'motion/react';
import { useReducedMotionSafe } from '@/lib/useReducedMotionSafe';
import StarButton from '@/components/StarButton';
import ForkButton from '@/components/ForkButton';
import ThemeToggle from '@/components/ThemeToggle';
import Logo from '@/components/icons/Logo';
import Reveal from '@/components/Reveal';
import InstallTabs, { InstallTab } from '@/components/InstallTabs';
import HeroInstall from '@/components/HeroInstall';
import InstallLab from '@/components/InstallLab';
import HeroReplay from '@/components/HeroReplay';
import Pipeline from '@/components/Pipeline';
import Showcase from '@/components/Showcase';
import RevealHeading from '@/components/RevealHeading';
import Journey from '@/components/Journey';
import FooterMark from '@/components/FooterMark';
import { duration, ease, fadeUp } from '@/lib/motion';
import { trackSpotlight } from '@/lib/spotlight';
import styles from './page.module.css';

const EXTENSION_TAB: InstallTab[] = [
  {
    id: 'ext-source',
    label: 'Build from source',
    lines: [
      { text: 'git clone https://github.com/dotandev/hintents.git' },
      { text: 'cd hintents/erst_extension' },
      { text: 'npm install' },
      { text: 'npm run compile' },
      { text: '', comment: true },
      { text: '# In VS Code: press F5 to launch the Extension Development Host', comment: true },
    ],
    note: '"ERST Tracer" is not yet published to the VS Code Marketplace — this runs it directly from source.',
  },
];

// Smaller capabilities, listed densely instead of as identical cards.
const ALSO = [
  { title: 'VS Code debugger', body: 'A DAP extension: breakpoints in Rust, step through host calls, inspect XDR, diff ledger state.' },
  { title: 'Error suggestions', body: 'Recognises common Soroban panics and host errors and proposes a concrete fix.' },
  { title: 'Security and token flow', body: 'Walks the trace for authorization gaps and follows every asset movement.' },
  { title: 'Offline replay', body: 'Mock ledger state for local WASM builds, snapshots and time travel, no RPC needed.' },
  { title: 'Regression batches', body: 'Replay a folder of saved transactions as a test suite after every contract change.' },
  { title: 'Fee estimates', body: 'Dry-run an unsubmitted envelope and see its resource cost before you send it.' },
];


const HEADLINE = ['Your', 'Stellar', 'companion,', 'from', 'first', 'build', 'to', 'mainnet.'];

const DOCS_URL = 'https://dotandev-hintents-75.mintlify.app/';

// Three ways in, by what the visitor wants to do first.
const ENTRIES = [
  {
    icon: Bug,
    title: 'Debug your first transaction',
    body: 'Replay a failed testnet transaction and land on the Rust line.',
    hint: 'erst debug <tx>',
    href: DOCS_URL,
  },
  {
    icon: Bot,
    title: 'Connect an AI agent',
    body: 'Give Claude Code, Cursor or VS Code real debugging tools.',
    hint: 'erst mcp',
    href: 'https://github.com/dotandev/hintents/blob/main/docs/MCP.md',
  },
  {
    icon: FlaskConical,
    title: 'Try the playground',
    body: 'Write and run a contract in the browser, nothing to install.',
    hint: 'playground.erstt.xyz',
    href: 'https://playground.erstt.xyz',
  },
];

export default function LandingPage() {
  const reduce = useReducedMotionSafe();
  // One definition for everyone: <MotionConfig reducedMotion="user"> makes the
  // movement instant for visitors who ask for reduced motion.
  const enter = fadeUp;

  return (
    <MotionConfig reducedMotion="user">
    <div className={styles.container}>
      <a href="#main" className={styles.skipLink}>
        Skip to content
      </a>
      <nav className={styles.nav} aria-label="Primary">
        <div className={styles.navContent}>
          <Link href="/" className={styles.navBrand} aria-label="Erst home">
            <span className={styles.navLogoIcon}>
              <Logo size={22} />
            </span>
            <span className={styles.navLogo}>Erst.</span>
          </Link>
          <a
            href="https://github.com/dotandev/hintents/releases/latest"
            target="_blank"
            rel="noopener noreferrer"
            className={styles.navVersion}
            title="Latest release notes"
          >
            v0.1.0
          </a>
          <div className={styles.navLinks}>
            <Link href="#journey">Journey</Link>
            <Link href="#features">Features</Link>
            <Link href="#install">Install</Link>
            <a href={DOCS_URL} target="_blank" rel="noopener noreferrer">
              Docs
            </a>
          </div>
          <div className={styles.navActions}>
            <ThemeToggle />
            <StarButton repo="dotandev/hintents" />
            <span className={styles.navFork}>
              <ForkButton repo="dotandev/hintents" />
            </span>
          </div>
        </div>
      </nav>

      <main id="main" className={styles.main}>
        <div className={styles.heroContent}>
          <motion.div
            className={styles.heroCopy}
            initial="hidden"
            animate="show"
            variants={{ show: { transition: { staggerChildren: 0.07 } } }}
          >
            <motion.h1
              className={styles.heroTitle}
              aria-label={HEADLINE.join(' ')}
              variants={{ show: { transition: { staggerChildren: reduce ? 0 : 0.055 } } }}
            >
              {HEADLINE.map((word, i) => (
                <React.Fragment key={i}>
                <span className={styles.wordMask} aria-hidden="true">
                  <motion.span
                    className={styles.word}
                    variants={{ hidden: { transform: 'translateY(105%)' }, show: { transform: 'translateY(0%)' } }}
                    transition={{ duration: duration.slow, ease: ease.out }}
                  >
                    {word}
                  </motion.span>
                </span>
                {i < HEADLINE.length - 1 ? ' ' : null}
                </React.Fragment>
              ))}
            </motion.h1>
            <motion.p className={styles.heroSubtitle} variants={enter} transition={{ duration: duration.base, ease: ease.out }}>
              Write in the playground, test against real ledger state, price a deployment before you send it, and when a
              transaction fails, see the exact line of Rust that broke it. From your terminal, your editor, or your AI
              agent.
            </motion.p>
            <motion.div variants={enter} transition={{ duration: duration.base, ease: ease.out }}>
              <HeroInstall />
            </motion.div>
            <motion.ul
              className={styles.entries}
              variants={{ show: { transition: { staggerChildren: 0.06 } } }}
            >
              {ENTRIES.map((e) => (
                <motion.li key={e.title} variants={enter} transition={{ duration: duration.base, ease: ease.out }}>
                  <a
                    href={e.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={styles.entry}
                    onPointerMove={trackSpotlight}
                  >
                    <span className={styles.entryIcon}>
                      <e.icon size={16} />
                    </span>
                    <span className={styles.entryTitle}>
                      {e.title}
                      <ArrowRight size={14} className={styles.entryArrow} />
                    </span>
                    <span className={styles.entryBody}>{e.body}</span>
                    <code className={styles.entryHint}>{e.hint}</code>
                  </a>
                </motion.li>
              ))}
            </motion.ul>
          </motion.div>

          <motion.div
            className={styles.heroReplay}
            initial={reduce ? false : { opacity: 0, transform: 'translateY(20px)' }}
            animate={{ opacity: 1, transform: 'translateY(0px)' }}
            transition={{ duration: duration.slow, ease: ease.out, delay: 0.25 }}
          >
            <HeroReplay />
          </motion.div>
        </div>
      </main>

      <section id="journey" className={styles.section}>
        <div className={styles.sectionContent}>
          <div className={styles.sectionHeader}>
            <RevealHeading>One companion for every stage.</RevealHeading>
            <p>
              The same engine runs in the playground, the CLI, your editor and your AI agent, so what you test is what
              you debug.
            </p>
          </div>
          <Journey />
        </div>
      </section>

      <section id="how" className={styles.sectionAlt}>
        <div className={styles.sectionContent}>
          <div className={styles.sectionHeader}>
            <RevealHeading>How a replay works.</RevealHeading>
            <p>
              No black box and no string matching: Erst runs the real Soroban host against the real ledger state, then
              explains what it saw.
            </p>
          </div>
          <Pipeline />
        </div>
      </section>

      <section id="features" className={styles.section}>
        <div className={styles.sectionContent}>
          <div className={styles.sectionHeader}>
            <RevealHeading>Every failure, explained.</RevealHeading>
            <p>What you get back from one replay, and from the tools built on the same engine.</p>
          </div>
          <Showcase />

          <div className={styles.alsoBlock}>
            <h3 className={styles.alsoTitle}>Also in the box</h3>
            <dl className={styles.alsoList}>
              {ALSO.map((item) => (
                <div key={item.title} className={styles.alsoItem}>
                  <dt>{item.title}</dt>
                  <dd>{item.body}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      </section>

      <section id="install" className={styles.sectionAlt}>
        <div className={styles.sectionContent}>
          <div className={styles.sectionHeader}>
            <RevealHeading>Set up in a minute.</RevealHeading>
            <p>
              Prebuilt binaries for macOS and Linux include the CLI and the simulator, so you need neither Go nor Rust.
              Pick your setup, watch what happens, then work through your first five minutes.
            </p>
          </div>
          <InstallLab />
        </div>
      </section>

      <section id="extension" className={styles.section}>
        <div className={styles.sectionContentSplit}>
          <div className={styles.extensionCopy}>
            <RevealHeading>Debug without leaving your editor.</RevealHeading>
            <p>
              &ldquo;ERST Tracer&rdquo; wires a Debug Adapter Protocol implementation into VS Code: set breakpoints in
              Rust, step through host function calls, inspect XDR payloads, diff ledger state, and search the trace
              tree, all on the same simulator behind the CLI.
            </p>
            <ul className={styles.checklist}>
              <li>DAP debugger with stack traces and variable inspection</li>
              <li>Searchable trace tree and inline code lenses</li>
              <li>XDR payload viewer and ledger state diff</li>
            </ul>
          </div>
          <Reveal delay={0.1} className={styles.extensionInstall}>
            <InstallTabs tabs={EXTENSION_TAB} />
          </Reveal>
        </div>
      </section>

      <footer className={styles.footer}>
        <FooterMark />
        <div className={styles.footerContent}>
          <div className={styles.footerBrand}>
            <span className={styles.footerLogo}>Erst.</span>
            <span className={styles.footerCopyright}>&copy; 2026 Erst &middot; Apache 2.0</span>
          </div>
          <div className={styles.footerLinks}>
            <a href="https://github.com/dotandev/hintents/releases" target="_blank" rel="noopener noreferrer">Releases</a>
            <a href={DOCS_URL} target="_blank" rel="noopener noreferrer">Documentation</a>
            <a href="https://crates.io/crates/erst-sim" target="_blank" rel="noopener noreferrer">crates.io</a>
            <a href="https://github.com/dotandev/hintents" target="_blank" rel="noopener noreferrer">GitHub</a>
          </div>
        </div>
      </footer>
    </div>
    </MotionConfig>
  );
}
