// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import React from 'react';
import type { ContractInfo } from '@/lib/soroban';
import { computeHealth, type CheckState } from '@/lib/health';
import { Panel } from './SidePanels';

const TONE: Record<CheckState, string> = { ok: 'text-ok', warn: 'text-warn', fail: 'text-err' };
const WORD: Record<CheckState, string> = { ok: 'ok', warn: 'warn', fail: 'fail' };

export default function HealthPanel({ info }: { info: ContractInfo }) {
  const checks = computeHealth(info);
  const problems = checks.filter((c) => c.state !== 'ok').length;
  return (
    <Panel
      title="Health"
      aside={<span className={problems ? 'text-warn' : 'text-ok'}>{problems ? `${problems} to check` : 'all clear'}</span>}
    >
      <ul className="divide-y divide-line">
        {checks.map((c) => (
          <li key={c.id} className="px-4 py-3 text-[13px]">
            <div className="flex items-start gap-2">
              <span className={`mt-[6px] status-dot ${TONE[c.state]}`} aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <span className="text-fg">{c.label}</span>
                  <span className={`font-mono text-[11px] ${TONE[c.state]}`}>
                    <span className="sr-only">Status: </span>
                    {WORD[c.state]}
                  </span>
                </div>
                <p className="font-mono text-[12px] text-fg-secondary break-words">{c.value}</p>
                <p className="text-xs text-fg-muted mt-0.5 break-words">{c.reason}</p>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
