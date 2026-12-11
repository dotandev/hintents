// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// @erstt/client: the network side of the Erstt SDK. Fetches transactions,
// simulates envelopes and looks up contract metadata over Soroban RPC, then
// hands everything to @erstt/core for analysis.

import {
  analyzeEnvelope,
  analyzeSimulation,
  isSorobanEnvelope,
  analyzeTransaction,
  evaluateRisks,
  verdict,
  type RuleContext,
  type AnalyzeOptions,
  type ConfirmedTransaction,
  type ContractErrorDirectory,
  type SimulationResponse,
  type TokenDirectory,
  type TransactionAnalysis,
} from '@erstt/core';
import { contract, xdr } from '@stellar/stellar-sdk';
import { proposeFix, type FixProposal } from './fixes.js';

export type { FixProposal, FixStep } from './fixes.js';
export { ErstBlockedError, ErstRejectedError, withErstReview, type ErstReviewOptions, type SignOptions, type TransactionSigner } from './signer.js';

export const DEFAULT_RPC: Record<string, string> = {
  mainnet: 'https://mainnet.sorobanrpc.com',
  testnet: 'https://soroban-testnet.stellar.org',
  futurenet: 'https://rpc-futurenet.stellar.org',
};

export interface ErstClientOptions {
  network: 'mainnet' | 'testnet' | 'futurenet' | (string & {});
  /** Soroban RPC endpoint. Defaults to a public endpoint for the network. */
  rpcUrl?: string;
  /** Per-request timeout. */
  timeoutMs?: number;
  fetch?: typeof fetch;
  /** Names for known contracts (a protocol catalog). */
  contractNames?: Record<string, string>;
  /**
   * The Erstt engine API (`erst serve`), for full replays of failures the
   * fast path cannot fully explain. Optional; without it only the fast path runs.
   */
  engineUrl?: string;
}

/** A full replay from the Erstt engine API (`GET /v1/replay/{network}/{hash}`). */
export interface EngineReplay {
  network: string;
  hash: string;
  ledger: number;
  on_chain_success: boolean;
  replay_status: string;
  /** Whether the replay reproduced what the network recorded. */
  faithful: boolean;
  error?: string;
  error_code?: string;
  diagnostic_events?: unknown[];
  logs?: string[];
  budget_usage?: Record<string, number>;
  stack_trace?: unknown;
  source_location?: { file: string; line: number; column?: number } | null;
  duration_ms: number;
  cached: boolean;
}

export class RpcError extends Error {
  constructor(message: string, readonly code?: number) {
    super(message);
    this.name = 'RpcError';
  }
}

export interface ExplainResult {
  status: 'found' | 'not_found';
  analysis: TransactionAnalysis | null;
  /** The engine's full replay, when requested and available. */
  replay?: EngineReplay | null;
  /** The transaction envelope, so a failure can be passed to fixTransaction. */
  envelopeXdr?: string;
  /** Ledger range the RPC still holds, so "not found" can say why. */
  retention?: { oldestLedger: number; latestLedger: number };
}

interface RawTransaction {
  status: 'SUCCESS' | 'FAILED' | 'NOT_FOUND';
  txHash?: string;
  envelopeXdr?: string;
  resultXdr?: string;
  resultMetaXdr?: string;
  diagnosticEventsXdr?: string[];
  events?: { diagnosticEventsXdr?: string[] };
  ledger?: number;
  oldestLedger?: number;
  latestLedger?: number;
}

export class ErstClient {
  readonly network: string;
  readonly rpcUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly contractNames: Record<string, string>;
  private readonly engineUrl: string | null;
  private readonly errorCache = new Map<string, Promise<Record<number, { name: string; description: string | null }>>>();
  private readonly tokenCache = new Map<string, Promise<TokenDirectory[string] | null>>();

  constructor(options: ErstClientOptions) {
    const url = options.rpcUrl ?? DEFAULT_RPC[options.network];
    if (!url) throw new Error(`No default RPC for network "${options.network}"; pass rpcUrl.`);
    this.network = options.network;
    this.rpcUrl = url;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    // Browsers require fetch to be called on the global object, not as a method of this client.
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.contractNames = options.contractNames ?? {};
    this.engineUrl = options.engineUrl ? options.engineUrl.replace(/\/+$/, '') : null;
  }

  /* ---------------------------------------------------------- raw RPC */

  async rpc<T>(method: string, params?: unknown): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(this.rpcUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: controller.signal,
      });
      if (!res.ok) throw new RpcError(`${method}: HTTP ${res.status}`, res.status);
      const body = (await res.json()) as { result?: T; error?: { message: string; code: number } };
      if (body.error) throw new RpcError(`${method}: ${body.error.message}`, body.error.code);
      return body.result as T;
    } finally {
      clearTimeout(timer);
    }
  }

  /* ------------------------------------------------------ transactions */

  /** Fetches a transaction in the shape @erstt/core analyzes, or null when the RPC does not have it. */
  async getTransaction(hash: string): Promise<{ tx: ConfirmedTransaction | null; raw: RawTransaction }> {
    const raw = await this.rpc<RawTransaction>('getTransaction', { hash: hash.toLowerCase() });
    if (raw.status === 'NOT_FOUND' || !raw.envelopeXdr || !raw.resultXdr) return { tx: null, raw };
    return {
      raw,
      tx: {
        network: this.network,
        hash: hash.toLowerCase(),
        envelopeXdr: raw.envelopeXdr,
        resultXdr: raw.resultXdr,
        resultMetaXdr: raw.resultMetaXdr ?? null,
        diagnosticEventsXdr: raw.diagnosticEventsXdr ?? raw.events?.diagnosticEventsXdr ?? null,
      },
    };
  }

  /**
   * Explains a confirmed transaction: what it did, and why it failed if it did.
   * With `deep: true` and an `engineUrl`, a failure the fast path cannot fully
   * explain also gets the engine's full replay.
   */
  async explainTransaction(hash: string, opts: { deep?: boolean } = {}): Promise<ExplainResult> {
    const { tx, raw } = await this.getTransaction(hash);
    if (!tx) {
      return {
        status: 'not_found',
        analysis: null,
        retention: raw.oldestLedger && raw.latestLedger ? { oldestLedger: raw.oldestLedger, latestLedger: raw.latestLedger } : undefined,
      };
    }
    const analysis = await this.enrich((o) => analyzeTransaction(tx, o));
    const result: ExplainResult = { status: 'found', analysis, envelopeXdr: tx.envelopeXdr };
    if (opts.deep && this.engineUrl && analysis.outcome.kind === 'failure' && analysis.outcome.cause.deeperAnalysisAvailable) {
      result.replay = await this.replayTransaction(hash).catch(() => null);
    }
    return result;
  }

  /**
   * Proposes a one-tap fix for a failed transaction: the corrected
   * transaction(s), unsigned and simulated before they are offered, or the
   * reason no transaction from this account can fix it. Pass the envelope
   * that failed (from `getTransaction`, or the one checked before signing).
   */
  fixTransaction(envelopeXdr: string, analysis: TransactionAnalysis): Promise<FixProposal> {
    return proposeFix({ network: this.network, rpc: (m, p) => this.rpc(m, p) }, envelopeXdr, analysis);
  }

  /** Full replay of a confirmed transaction from the Erstt engine API. Requires `engineUrl`. */
  async replayTransaction(hash: string): Promise<EngineReplay> {
    if (!this.engineUrl) throw new Error('replayTransaction needs engineUrl (an `erst serve` endpoint).');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(this.timeoutMs, 90_000));
    try {
      const res = await this.fetchImpl(`${this.engineUrl}/v1/replay/${encodeURIComponent(this.network)}/${hash.toLowerCase()}`, { signal: controller.signal });
      const body = (await res.json()) as EngineReplay & { status?: string; message?: string };
      if (!res.ok) throw new RpcError(`engine: ${body.message ?? `HTTP ${res.status}`}`, res.status);
      return body;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Checks an envelope before it is signed or submitted: simulates it and
   * reports whether it would fail, why, what it would move, the risk findings
   * and a verdict (block, confirm or proceed). `risk` supplies what only the
   * app knows: the user's account, address history, denylists and contract
   * facts such as verified builds.
   */
  async checkTransaction(envelopeXdr: string, risk: RuleContext = {}): Promise<TransactionAnalysis> {
    // RPC only simulates Soroban transactions; a classic one would come back as
    // an "unsupported operation" error, which is not a prediction of failure.
    if (!isSorobanEnvelope(envelopeXdr)) {
      const analysis = analyzeEnvelope({ network: this.network, envelopeXdr });
      const latest = risk.currentLedger ?? (await this.rpc<{ sequence: number }>('getLatestLedger').catch(() => null))?.sequence;
      const findings = evaluateRisks(analysis, { ...risk, currentLedger: latest });
      return { ...analysis, findings, verdict: verdict(findings) };
    }
    const [simulation, latest] = await Promise.all([
      this.rpc<SimulationResponse>('simulateTransaction', { transaction: envelopeXdr }),
      risk.currentLedger === undefined ? this.rpc<{ sequence: number }>('getLatestLedger').catch(() => null) : Promise.resolve(null),
    ]);
    let tokens: RuleContext['tokens'];
    const analysis = await this.enrich((opts) => {
      tokens = opts.tokens;
      return analyzeSimulation({ network: this.network, envelopeXdr, simulation }, opts);
    });
    const findings = evaluateRisks(analysis, {
      ...risk,
      currentLedger: risk.currentLedger ?? latest?.sequence,
      tokens: { ...(tokens ?? {}), ...(risk.tokens ?? {}) },
    });
    return { ...analysis, findings, verdict: verdict(findings) };
  }

  /**
   * Runs an analysis, then fills in what it referenced but could not name:
   * contract error names from contract specs and token symbols and decimals.
   */
  private async enrich(run: (opts: AnalyzeOptions) => TransactionAnalysis): Promise<TransactionAnalysis> {
    const first = run({ contractNames: this.contractNames });
    const contractErrors: ContractErrorDirectory = {};
    const tokens: TokenDirectory = {};

    const lookups: Promise<void>[] = [];
    const cause = first.outcome.kind === 'failure' ? first.outcome.cause : null;
    if (cause?.contractError && !cause.contractError.name && cause.contractError.contractId) {
      const id = cause.contractError.contractId;
      lookups.push(this.contractErrors(id).then((e) => { contractErrors[id] = e; }).catch(() => undefined));
    }
    const unknownTokens = new Set<string>();
    for (const e of first.effects) if (e.asset.decimals === null) unknownTokens.add(e.asset.id);
    for (const a of first.approvals) if (a.asset.decimals === null) unknownTokens.add(a.asset.id);
    for (const id of unknownTokens) {
      lookups.push(this.tokenInfo(id).then((t) => { if (t) tokens[id] = t; }).catch(() => undefined));
    }
    if (lookups.length === 0) return first;
    await Promise.all(lookups);
    return run({ contractNames: this.contractNames, contractErrors, tokens });
  }

  /* ------------------------------------------------------- contracts */

  /** Error names a contract declares in its spec (`#[contracterror]`). */
  contractErrors(contractId: string): Promise<Record<number, { name: string; description: string | null }>> {
    let p = this.errorCache.get(contractId);
    if (!p) {
      p = this.contractWasm(contractId).then((wasm) => {
        const out: Record<number, { name: string; description: string | null }> = {};
        if (!wasm) return out;
        const spec = contract.Spec.fromWasm(wasm as never);
        // Spec fields may be strings or byte buffers depending on the SDK build.
        for (const c of spec.errorCases() as unknown as { name: unknown; value: unknown; doc: unknown }[]) {
          const value = Number(c.value);
          const doc = c.doc == null ? '' : String(c.doc).trim();
          if (Number.isInteger(value) && !(value in out)) out[value] = { name: String(c.name), description: doc || null };
        }
        return out;
      });
      this.errorCache.set(contractId, p);
    }
    return p;
  }

  /** The WASM a contract runs, or null for built-in contracts (Stellar Asset Contracts). */
  async contractWasm(contractId: string): Promise<Uint8Array | null> {
    const instance = await this.contractInstance(contractId);
    const wasmHash = (instance?.executable as { wasm?: string } | undefined)?.wasm;
    if (!wasmHash) return null;
    const key = xdr.LedgerKey.fromJson({ contract_code: { hash: wasmHash } } as never).toXdr('base64');
    const entry = await this.ledgerEntry(key);
    const hex = (entry as { contract_code?: { code?: string } } | null)?.contract_code?.code;
    return hex ? hexBytes(hex) : null;
  }

  /** Symbol and decimals of a token contract, from SEP-41 metadata in its instance storage. */
  tokenInfo(contractId: string): Promise<TokenDirectory[string] | null> {
    let p = this.tokenCache.get(contractId);
    if (!p) {
      p = this.contractInstance(contractId).then((instance) => {
        const storage = (instance?.storage as { key: unknown; val: unknown }[] | undefined) ?? [];
        for (const { key, val } of storage) {
          if ((key as { symbol?: string }).symbol !== 'METADATA') continue;
          const fields: Record<string, unknown> = {};
          for (const e of ((val as { map?: { key: { symbol?: string }; val: Record<string, unknown> }[] }).map ?? [])) {
            if (e.key.symbol) fields[e.key.symbol] = Object.values(e.val)[0];
          }
          const decimals = Number(fields.decimal);
          const symbol = typeof fields.symbol === 'string' ? fields.symbol : null;
          if (symbol && Number.isInteger(decimals)) return { code: symbol, decimals };
        }
        return null;
      });
      this.tokenCache.set(contractId, p);
    }
    return p;
  }

  private async contractInstance(contractId: string): Promise<Record<string, unknown> | null> {
    const key = xdr.LedgerKey.fromJson({
      contract_data: { contract: contractId, key: 'ledger_key_contract_instance', durability: 'persistent' },
    } as never).toXdr('base64');
    const entry = (await this.ledgerEntry(key)) as { contract_data?: { val?: { contract_instance?: Record<string, unknown> } } } | null;
    return entry?.contract_data?.val?.contract_instance ?? null;
  }

  private async ledgerEntry(keyXdr: string): Promise<unknown | null> {
    const res = await this.rpc<{ entries?: { xdr: string }[] | null }>('getLedgerEntries', { keys: [keyXdr] });
    const first = res.entries?.[0];
    return first ? (xdr.LedgerEntryData.fromXdr(first.xdr, 'base64').toJson() as unknown) : null;
  }
}

function hexBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export type { TransactionAnalysis } from '@erstt/core';
