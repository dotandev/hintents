// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import { Icon } from '../Icon';
import styles from './mdx.module.css';

export function CopyButton({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
    } catch {
      const area = document.createElement('textarea');
      area.value = code;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      area.remove();
    }
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1600);
  };

  return (
    <button
      type="button"
      className={styles.copy}
      data-copied={copied || undefined}
      onClick={copy}
      aria-label={copied ? 'Copied' : 'Copy code'}
    >
      <span className={styles.copyIcons} aria-hidden="true">
        <Icon icon="copy" size={13} className={styles.copyIconIdle} />
        <Icon icon="check" size={13} className={styles.copyIconDone} />
      </span>
      <span className={styles.copyLabel} aria-live="polite">
        {copied ? 'Copied' : 'Copy'}
      </span>
    </button>
  );
}

export function TabbedPanels({
  labels,
  children,
  variant = 'tabs',
}: {
  labels: string[];
  children: React.ReactNode;
  variant?: 'tabs' | 'code';
}) {
  const [active, setActive] = useState(0);
  const base = useId();
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const panels = React.Children.toArray(children);

  const onKeyDown = (e: React.KeyboardEvent) => {
    let next = active;
    if (e.key === 'ArrowRight') next = (active + 1) % labels.length;
    else if (e.key === 'ArrowLeft') next = (active - 1 + labels.length) % labels.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = labels.length - 1;
    else return;
    e.preventDefault();
    setActive(next);
    tabRefs.current[next]?.focus();
  };

  return (
    <div className={variant === 'code' ? styles.codeGroup : styles.tabs}>
      <div className={styles.tabList} role="tablist" onKeyDown={onKeyDown}>
        {labels.map((label, i) => (
          <button
            key={label + i}
            ref={(el) => {
              tabRefs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`${base}-tab-${i}`}
            aria-selected={i === active}
            aria-controls={`${base}-panel-${i}`}
            tabIndex={i === active ? 0 : -1}
            className={styles.tab}
            onClick={() => setActive(i)}
          >
            {label}
          </button>
        ))}
      </div>
      {panels.map((panel, i) => (
        <div
          key={i}
          role="tabpanel"
          id={`${base}-panel-${i}`}
          aria-labelledby={`${base}-tab-${i}`}
          hidden={i !== active}
          className={variant === 'code' ? styles.codePanel : styles.tabPanel}
        >
          {panel}
        </div>
      ))}
    </div>
  );
}
