// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import ContractSearch from '@/components/ContractSearch';

export const metadata = {
  title: 'Decode a failed transaction · Erstt explorer',
  description: 'Turn a failed Soroban transaction into the contract error name, a plain explanation and a call tree.',
};

const STEPS = [
  ['Result code', 'tx_failed, trapped, resource_limit_exceeded… in plain words'],
  ['Contract call', 'function and arguments, named and typed from the contract’s own spec'],
  ['Host error', 'Error(Contract, #N) mapped to the error enum case and its doc comment; Auth, Budget, Storage and WasmVm errors explained with a likely cause'],
  ['Call tree', 'every cross-contract call and return, from diagnostic events when the RPC provides them'],
  ['Fee and resources', 'what was charged, what was declared and what the host measured'],
];

export default function DecodePage() {
  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 py-14 sm:py-20">
      <p className="font-mono text-xs text-fg-muted mb-3">failure decoder</p>
      <h1 className="text-3xl sm:text-4xl font-semibold tracking-tight mb-3 text-balance">Decode a failed transaction</h1>
      <p className="text-fg-secondary mb-8 text-pretty">
        Paste the hash of a transaction from the last week. Soroban RPC keeps about 7 days of history; older hashes need an
        archive RPC or <span className="font-mono text-fg">erst debug</span>.
      </p>
      <ContractSearch size="hero" />
      <div className="mt-12 rounded-xl border border-line bg-bg-elevated overflow-hidden">
        <div className="h-9 flex items-center px-4 border-b border-line bg-surface font-mono text-[11px] text-fg-muted">what you get</div>
        <dl className="divide-y divide-line">
          {STEPS.map(([k, v]) => (
            <div key={k} className="grid sm:grid-cols-[10rem_minmax(0,1fr)] gap-1 sm:gap-4 px-4 py-3">
              <dt className="font-mono text-[12px] text-fg">{k}</dt>
              <dd className="text-sm text-fg-secondary">{v}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
