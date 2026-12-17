// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

'use client';

import React, { useEffect, useState } from 'react';
import { Icon } from './Icon';
import styles from './chrome.module.css';

// Same behaviour and storage key as erst-ui's toggle, so a choice made on
// erstt.xyz carries over when both are served from one origin.
type Mode = 'auto' | 'light' | 'dark';
const ORDER: Mode[] = ['auto', 'light', 'dark'];
const STORAGE_KEY = 'erst-theme';
const ICONS: Record<Mode, string> = { auto: 'laptop', light: 'sun', dark: 'moon' };
const LABELS: Record<Mode, string> = { auto: 'system', light: 'light', dark: 'dark' };

export default function ThemeToggle() {
  const [mode, setMode] = useState<Mode>('auto');

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(STORAGE_KEY);
      if (stored === 'light' || stored === 'dark') setMode(stored);
    } catch {
      // Storage blocked: stay on system.
    }
  }, []);

  const applyMode = (next: Mode) => {
    setMode(next);
    try {
      if (next === 'auto') {
        document.documentElement.removeAttribute('data-theme');
        window.localStorage.removeItem(STORAGE_KEY);
      } else {
        document.documentElement.setAttribute('data-theme', next);
        window.localStorage.setItem(STORAGE_KEY, next);
      }
    } catch {
      // Ignore storage failures; the attribute is already applied.
    }
  };

  const cycle = () => applyMode(ORDER[(ORDER.indexOf(mode) + 1) % ORDER.length]);

  return (
    <button
      type="button"
      onClick={cycle}
      className={styles.iconButton}
      aria-label={`Theme: ${LABELS[mode]}. Click to change.`}
      title={`Theme: ${LABELS[mode]}`}
    >
      <Icon icon={ICONS[mode]} size={15} />
    </button>
  );
}
