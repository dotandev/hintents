// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import CopyButton from './CopyButton';

/** One shell command with a prompt and a copy button. Wraps instead of scrolling the page. */
export default function CommandLine({ command, label }: { command: string; label: string }) {
  return (
    <div className="flex items-start gap-2 rounded-md border border-line bg-bg px-2.5 py-2 font-mono text-[12px] leading-relaxed">
      <span className="text-fg-muted select-none" aria-hidden="true">
        $
      </span>
      <code className="min-w-0 flex-1 [overflow-wrap:anywhere] text-fg">{command}</code>
      <CopyButton value={command} label={label} className="-my-0.5" />
    </div>
  );
}
