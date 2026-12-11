// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import React, { useId, useState } from 'react';
import { Download } from 'lucide-react';
import type { ContractInfo } from '@/lib/soroban';
import { describeLedgersAhead, formatBytes } from '@/lib/soroban';
import { NETWORKS } from '@/lib/networks';
import { sacAssetLabel } from '@/lib/format';
import { trackSpotlight } from '@/lib/spotlight';
import CopyButton from '../CopyButton';
import CommandLine from '../CommandLine';

export function Panel({
  title,
  aside,
  children,
  className = '',
}: {
  title: string;
  aside?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section
      onPointerMove={trackSpotlight}
      className={`spotlight rounded-xl border border-line bg-bg-elevated overflow-hidden min-w-0 ${className}`}
    >
      <header className="flex items-center justify-between gap-3 h-9 px-4 border-b border-line bg-surface font-mono text-[11px] text-fg-secondary">
        <h2 className="font-medium">{title}</h2>
        {aside}
      </header>
      {children}
    </section>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-3 px-4 py-2 text-[13px]">
      <dt className="text-fg-muted">{label}</dt>
      <dd className="min-w-0 text-fg break-words">{children}</dd>
    </div>
  );
}

function TtlValue({ liveUntil, archived, latest }: { liveUntil: number | null; archived: boolean; latest: number }) {
  if (liveUntil === null) return <span className="text-fg-muted">not reported by RPC</span>;
  if (archived) {
    return (
      <span className="inline-flex items-center gap-1.5 text-warn">
        <span className="status-dot" aria-hidden="true" />
        archived at ledger <span className="font-mono">{liveUntil.toLocaleString('en-US')}</span>
      </span>
    );
  }
  return (
    <span>
      <span className="inline-flex items-center gap-1.5 text-ok">
        <span className="status-dot" aria-hidden="true" />
        <span className="text-fg">
          ledger <span className="font-mono">{liveUntil.toLocaleString('en-US')}</span>
        </span>
      </span>
      <span className="block text-xs text-fg-muted">{describeLedgersAhead(liveUntil - latest)} from now</span>
    </span>
  );
}

export function OverviewPanel({ info }: { info: ContractInfo }) {
  const ex = info.executable;
  const meta = ex.kind === 'wasm' ? ex.meta : [];
  const sdk = meta.find((m) => m.key === 'rssdkver')?.val;
  const rust = meta.find((m) => m.key === 'rsver')?.val;
  const otherMeta = meta.filter((m) => m.key !== 'rssdkver' && m.key !== 'rsver');
  const asset = ex.kind === 'stellar-asset' ? sacAssetLabel(info.instance.storage) : null;

  const downloadWasm = () => {
    if (ex.kind !== 'wasm' || !ex.code) return;
    const blob = new Blob([ex.code.bytes as BlobPart], { type: 'application/wasm' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${ex.hash.slice(0, 12)}.wasm`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <Panel title="Overview" aside={<span className="text-fg-muted">ledger {info.latestLedger.toLocaleString('en-US')}</span>}>
      <dl className="divide-y divide-line">
        <Row label="Network">{NETWORKS[info.network].label}</Row>
        <Row label="Executable">{ex.kind === 'wasm' ? 'WASM contract' : 'Stellar asset contract (built in)'}</Row>
        {asset && <Row label="Asset">{asset}</Row>}
        {ex.kind === 'wasm' && (
          <>
            <Row label="WASM hash">
              <span className="flex items-start gap-2">
                <span className="font-mono text-[12px] break-all">{ex.hash}</span>
                <CopyButton value={ex.hash} label="WASM hash" />
              </span>
            </Row>
            <Row label="WASM size">
              {ex.code ? <span className="font-mono">{formatBytes(ex.code.size)}</span> : <span className="text-warn">code entry unavailable</span>}
            </Row>
            <Row label="Protocol">
              {ex.protocol ? (
                <span className="font-mono">
                  {ex.protocol.protocol}
                  {ex.protocol.preRelease ? ` (pre-release ${ex.protocol.preRelease})` : ''}
                </span>
              ) : (
                <span className="text-fg-muted">not declared</span>
              )}
            </Row>
            {sdk && (
              <Row label="soroban-sdk">
                <span className="font-mono" title={sdk}>
                  {sdk.split('#')[0]}
                  {sdk.includes('#') && <span className="text-fg-muted"> #{sdk.split('#')[1].slice(0, 7)}</span>}
                </span>
              </Row>
            )}
            {rust && (
              <Row label="Rust">
                <span className="font-mono">{rust}</span>
              </Row>
            )}
            {otherMeta.map((m) => (
              <Row key={m.key} label={m.key}>
                <span className="font-mono text-[12px]">{m.val}</span>
              </Row>
            ))}
          </>
        )}
        <Row label="Instance TTL">
          <TtlValue liveUntil={info.instance.liveUntilLedger} archived={info.instance.archived} latest={info.latestLedger} />
        </Row>
        {ex.kind === 'wasm' && ex.code && (
          <Row label="Code TTL">
            <TtlValue liveUntil={ex.code.liveUntilLedger} archived={ex.code.archived} latest={info.latestLedger} />
          </Row>
        )}
        {info.instance.lastModifiedLedger !== null && (
          <Row label="Last modified">
            ledger <span className="font-mono">{info.instance.lastModifiedLedger.toLocaleString('en-US')}</span>
          </Row>
        )}
      </dl>
      {ex.kind === 'wasm' && ex.code && (
        <div className="px-4 py-3 border-t border-line">
          <button
            type="button"
            onClick={downloadWasm}
            className="inline-flex items-center gap-2 h-9 px-3 rounded-md border border-line-strong bg-surface text-sm text-fg hover:bg-surface-hover transition-colors"
          >
            <Download size={14} />
            Download WASM ({formatBytes(ex.code.size)})
          </button>
        </div>
      )}
    </Panel>
  );
}

const TX_HASH = /^[0-9a-f]{64}$/i;

export function DebugPanel({ info }: { info: ContractInfo }) {
  const [tx, setTx] = useState('');
  const txId = useId();
  const net = info.network;
  const txValid = TX_HASH.test(tx.trim());
  const txArg = txValid ? tx.trim().toLowerCase() : '<tx-hash>';
  const wasmFile = info.executable.kind === 'wasm' ? `${info.executable.hash.slice(0, 12)}.wasm` : null;

  return (
    <Panel title="Debug with Erstt" aside={<span className="text-fg-muted">CLI</span>}>
      <div className="flex flex-col gap-4 px-4 py-4">
        <div>
          <label htmlFor={txId} className="block text-sm text-fg mb-1">
            Replay a failed transaction locally
          </label>
          <p className="text-xs text-fg-secondary mb-2">
            Paste the transaction hash to fill in the command. Erstt replays it and maps the failure to the contract call.
          </p>
          <input
            id={txId}
            value={tx}
            onChange={(e) => setTx(e.target.value)}
            placeholder="Transaction hash (64 hex characters)"
            spellCheck={false}
            className={`w-full h-9 mb-2 rounded-md border bg-bg px-2.5 font-mono text-base sm:text-[12px] text-fg placeholder:text-fg-muted outline-none focus:border-accent ${
              tx.trim() && !txValid ? 'border-err' : 'border-line-strong'
            }`}
            aria-invalid={!!tx.trim() && !txValid}
          />
          {tx.trim() && !txValid && <p className="text-xs text-err mb-2">A transaction hash is 64 hexadecimal characters.</p>}
          <CommandLine command={`erst debug ${txArg} --network ${net}`} label="debug command" />
        </div>

        <div>
          <p className="text-sm text-fg mb-1">Snapshot this contract for local runs</p>
          <p className="text-xs text-fg-secondary mb-2">Fetches the instance and its WASM into a snapshot the simulator can load.</p>
          <CommandLine command={`erst import --contract ${info.contractId} -o snapshot.json --network ${net}`} label="import command" />
        </div>

        {wasmFile && (
          <div>
            <p className="text-sm text-fg mb-1">Print the ABI from the downloaded WASM</p>
            <CommandLine command={`erst abi ${wasmFile}`} label="abi command" />
          </div>
        )}

        <div>
          <p className="text-sm text-fg mb-1">Let your coding agent ask Erstt</p>
          <p className="text-xs text-fg-secondary mb-2">Runs Erstt as an MCP server on stdio.</p>
          <CommandLine command="erst mcp" label="mcp command" />
        </div>

        <p className="text-xs text-fg-muted">
          Need the CLI?{' '}
          <a href="https://erstt.xyz" className="text-fg-secondary underline underline-offset-2 hover:text-fg">
            Install instructions on erstt.xyz
          </a>
        </p>
      </div>
    </Panel>
  );
}
