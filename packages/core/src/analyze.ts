// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import { ANALYSIS_SCHEMA, type FailureCause, type TransactionAnalysis } from './analysis.js';
import type { TokenDirectory } from './assets.js';
import { classifyResult, finish, hostErrorFromEvents, hostErrorFromText, outerCall, type ClassifyContext, type ContractErrorDirectory } from './classify.js';
import { authGrant, authorizations, parseEnvelope, summarizeOperations } from './envelope.js';
import { computeEffects, normalizeEvent, type NormalizedEvent } from './events.js';
import { arm, arr, decode, obj, scValDisplay, str, tryDecode, type Json } from './xdr.js';

export interface AnalyzeOptions {
  /** Symbol and decimals for token contracts that are not Stellar Asset Contracts. */
  tokens?: TokenDirectory;
  /** Error names from contract specs, so contract errors are shown by name. */
  contractErrors?: ContractErrorDirectory;
  /** Display names for contracts, e.g. "Soroswap router". */
  contractNames?: Record<string, string>;
}

/** A confirmed transaction, as Soroban RPC getTransaction or getTransactions returns it. */
export interface ConfirmedTransaction {
  network: string;
  hash?: string | null;
  envelopeXdr: string;
  resultXdr: string;
  resultMetaXdr?: string | null;
  /** Diagnostic events, when the RPC returns them separately from the meta. */
  diagnosticEventsXdr?: string[] | null;
}

/** Analyzes a transaction that has been applied to the ledger (success or failure). */
export function analyzeTransaction(tx: ConfirmedTransaction, options: AnalyzeOptions = {}): TransactionAnalysis {
  const envelope = parseEnvelope(decode('TransactionEnvelope', tx.envelopeXdr));
  const result = decode('TransactionResult', tx.resultXdr);
  const meta = tryDecode('TransactionMeta', tx.resultMetaXdr);
  const { diagnostic, contract } = eventsFromMeta(meta);
  if (diagnostic.length === 0 && tx.diagnosticEventsXdr?.length) {
    for (const d of tx.diagnosticEventsXdr) {
      const j = tryDecode('DiagnosticEvent', d);
      if (j) diagnostic.push(normalizeEvent(j));
    }
  }

  const ctx = context(envelope.operations, diagnostic, options);
  const [code] = arm(obj(result).result);
  const success = code === 'tx_success' || code === 'tx_fee_bump_inner_success';
  const fx = computeEffects(contract, options.tokens ?? {});

  return {
    schema: ANALYSIS_SCHEMA,
    network: tx.network,
    hash: tx.hash ?? null,
    source: 'result',
    outcome: success ? { kind: 'success' } : { kind: 'failure', cause: classifyResult(result, ctx) },
    operations: summarizeOperations(envelope, options.tokens ?? {}),
    effects: fx.effects,
    approvals: fx.approvals,
    authorizations: authorizations(envelope),
    returnValue: success ? metaReturnValue(meta) : null,
    fees: {
      charged: str(obj(result).fee_charged),
      max: envelope.maxFee,
      resource: envelope.resourceFee,
      payer: envelope.feePayer,
    },
    unrecognizedEvents: fx.unrecognized,
  };
}

/** The parts of a Soroban RPC simulateTransaction response the analysis uses. */
export interface SimulationResponse {
  error?: string;
  events?: string[];
  /** Per host function: the authorization entries it needs and its return value (ScVal). */
  results?: { auth?: string[]; xdr?: string }[];
  restorePreamble?: unknown;
  minResourceFee?: string;
  transactionData?: string;
}

/** Analyzes an unsigned or signed envelope from its simulation, before submission. */
export function analyzeSimulation(
  input: { network: string; envelopeXdr: string; hash?: string | null; simulation: SimulationResponse },
  options: AnalyzeOptions = {},
): TransactionAnalysis {
  const envelope = parseEnvelope(decode('TransactionEnvelope', input.envelopeXdr));
  const events: NormalizedEvent[] = [];
  for (const e of input.simulation.events ?? []) {
    const j = tryDecode('DiagnosticEvent', e);
    if (j) events.push(normalizeEvent(j));
  }
  const ctx = context(envelope.operations, events, options);
  const invokeIndex = envelope.operations.findIndex((op) => arm(op.body)[0] === 'invoke_host_function');
  const invokedContract = str(obj(arm(obj(arm(envelope.operations[invokeIndex]?.body)[1]).host_function)[1]).contract_address) ?? undefined;

  let outcome: TransactionAnalysis['outcome'] = { kind: 'success' };
  if (input.simulation.error) {
    const outer = invokeIndex >= 0 ? outerCall(ctx, invokeIndex) : undefined;
    const draft = hostErrorFromEvents(ctx, outer) ?? hostErrorFromText(input.simulation.error, ctx, invokedContract, outer);
    const cause: FailureCause = draft
      ? finish({ ...draft, operationIndex: invokeIndex >= 0 ? invokeIndex : null }, ctx)
      : finish({ code: 'unknown', resultCodes: ['simulation_error'], operationIndex: invokeIndex >= 0 ? invokeIndex : null, params: { detail: firstLine(input.simulation.error) }, developer: input.simulation.error, deeper: true }, ctx);
    outcome = { kind: 'failure', cause };
  } else if (input.simulation.restorePreamble) {
    outcome = {
      kind: 'failure',
      cause: finish({ code: 'entry_archived', resultCodes: ['restore_preamble'], operationIndex: invokeIndex >= 0 ? invokeIndex : null, params: {}, developer: 'Simulation returned a restorePreamble: some footprint entries are archived and must be restored first.' }, ctx),
    };
  }

  const fx = computeEffects(events.filter((e) => e.type === 'contract'), options.tokens ?? {});
  let grants = authorizations(envelope);
  if (grants.length === 0) {
    const source = str(envelope.operations[invokeIndex]?.source_account) ?? envelope.source;
    for (const r of input.simulation.results ?? []) {
      for (const a of r.auth ?? []) {
        const j = tryDecode('SorobanAuthorizationEntry', a);
        if (j) grants.push(authGrant(j, source));
      }
    }
  }
  const ret = input.simulation.results?.[0]?.xdr;
  const retJson = outcome.kind === 'success' ? tryDecode('ScVal', ret) : null;
  return {
    schema: ANALYSIS_SCHEMA,
    network: input.network,
    hash: input.hash ?? null,
    source: 'simulation',
    outcome,
    operations: summarizeOperations(envelope, options.tokens ?? {}),
    effects: fx.effects,
    approvals: fx.approvals,
    authorizations: grants,
    returnValue: retJson !== null ? scValDisplay(retJson) : null,
    fees: { charged: null, max: envelope.maxFee, resource: input.simulation.minResourceFee ?? envelope.resourceFee, payer: envelope.feePayer },
    unrecognizedEvents: fx.unrecognized,
  };
}

/** Whether an envelope contains Soroban operations, which RPC can simulate. */
export function isSorobanEnvelope(envelopeXdr: string): boolean {
  const envelope = parseEnvelope(decode('TransactionEnvelope', envelopeXdr));
  return envelope.operations.some((op) => ['invoke_host_function', 'extend_footprint_ttl', 'restore_footprint'].includes(arm(op.body)[0]));
}

/**
 * Decodes an envelope without simulating it: operations, destinations,
 * account-control changes and fees, with an unknown outcome. For classic
 * transactions, which RPC does not simulate; the rules engine still runs on it.
 */
export function analyzeEnvelope(input: { network: string; envelopeXdr: string; hash?: string | null }, options: AnalyzeOptions = {}): TransactionAnalysis {
  const envelope = parseEnvelope(decode('TransactionEnvelope', input.envelopeXdr));
  return {
    schema: ANALYSIS_SCHEMA,
    network: input.network,
    hash: input.hash ?? null,
    source: 'envelope',
    outcome: { kind: 'unknown', reason: 'Classic operations are not simulated, so whether this succeeds depends on the account state when it is submitted.' },
    operations: summarizeOperations(envelope, options.tokens ?? {}),
    effects: [],
    approvals: [],
    authorizations: authorizations(envelope),
    returnValue: null,
    fees: { charged: null, max: envelope.maxFee, resource: envelope.resourceFee, payer: envelope.feePayer },
    unrecognizedEvents: 0,
  };
}

/* ------------------------------------------------------------- helpers */

function context(operations: ReturnType<typeof parseEnvelope>['operations'], events: NormalizedEvent[], options: AnalyzeOptions): ClassifyContext {
  const assetCodes: Record<string, string> = {};
  for (const [id, t] of Object.entries(options.tokens ?? {})) assetCodes[id] = t.code;
  return { operations, events, contractErrors: options.contractErrors ?? {}, contractNames: options.contractNames ?? {}, assetCodes };
}

/** Pulls diagnostic events and applied contract events out of TransactionMeta v3 or v4. */
export function eventsFromMeta(meta: Json | null): { diagnostic: NormalizedEvent[]; contract: NormalizedEvent[] } {
  const diagnostic: NormalizedEvent[] = [];
  const contract: NormalizedEvent[] = [];
  if (!meta) return { diagnostic, contract };
  const [version, body] = arm(meta);
  const m = obj(body);
  if (version === 'v4') {
    for (const d of arr(m.diagnostic_events)) diagnostic.push(normalizeEvent(d));
    for (const t of arr(m.events)) contract.push(normalizeEvent(t));
    for (const op of arr(m.operations)) for (const e of arr(obj(op).events)) contract.push(normalizeEvent(e));
  } else if (version === 'v3') {
    const sm = obj(m.soroban_meta);
    for (const d of arr(sm.diagnostic_events)) diagnostic.push(normalizeEvent(d));
    for (const e of arr(sm.events)) contract.push(normalizeEvent(e));
  }
  return { diagnostic, contract };
}

function metaReturnValue(meta: Json | null): string | null {
  if (!meta) return null;
  const rv = obj(obj(arm(meta)[1]).soroban_meta).return_value;
  return rv === undefined || rv === null ? null : scValDisplay(rv);
}

const firstLine = (s: string) => s.split('\n')[0]?.slice(0, 200) ?? s;
