// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';

type State = 'idle' | 'copied' | 'failed';

/** Icon button that copies `value`, with a visible and announced result. */
export default function CopyButton({
  value,
  label,
  className = '',
}: {
  value: string;
  /** What is being copied, e.g. "contract ID". Used in the accessible name. */
  label: string;
  className?: string;
}) {
  const [state, setState] = useState<State>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setState('copied');
    } catch {
      setState('failed');
    }
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setState('idle'), 1600);
  };

  return (
    <button
      type="button"
      onClick={copy}
      className={`inline-flex items-center justify-center gap-1.5 h-7 min-w-7 px-1.5 rounded-md border border-line text-fg-muted hover:text-fg hover:border-line-strong hover:bg-surface-hover transition-colors shrink-0 ${className}`}
      aria-label={`Copy ${label}`}
      title={`Copy ${label}`}
    >
      {state === 'copied' ? <Check size={13} className="text-ok" /> : <Copy size={13} />}
      <span className="sr-only" aria-live="polite">
        {state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : ''}
      </span>
      {state === 'failed' && <span className="text-[11px] text-err">Copy failed</span>}
    </button>
  );
}
