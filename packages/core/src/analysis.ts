// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// The normalized analysis every Erstt surface renders from. The JSON Schema in
// schema/analysis.schema.json describes the same shape for other languages.

import type { Finding, Verdict } from './rules.js';
import type { CauseCode, CauseCategory } from './taxonomy.js';

export const ANALYSIS_SCHEMA = 'erst.analysis/1' as const;

/** Integer amounts are decimal strings: i128 values do not fit in a JS number. */
export type IntString = string;

export interface TransactionAnalysis {
  schema: typeof ANALYSIS_SCHEMA;
  network: string;
  /** The transaction hash, when the caller knows it (confirmed transactions). */
  hash: string | null;
  /** result: applied on chain; simulation: simulated before signing; envelope: decoded only, not simulated. */
  source: 'result' | 'simulation' | 'envelope';
  outcome: Outcome;
  operations: OperationSummary[];
  /** Net asset movements per account and asset. Fees are listed in `fees`, not here. */
  effects: AssetDelta[];
  /** Allowances granted by this transaction (SEP-41 approve). */
  approvals: Approval[];
  /**
   * Who authorizes what. From the envelope's Soroban authorization entries,
   * or, for a simulated envelope that has none yet, from the entries the
   * simulation says the transaction will need.
   */
  authorizations: AuthGrant[];
  /** The contract call's return value, when known (simulation or Soroban meta). */
  returnValue: string | null;
  fees: Fees;
  /** Events that could not be turned into effects, kept so nothing is hidden. */
  unrecognizedEvents: number;
  /** Risk findings, when the rules engine ran (pre-sign checks). Most severe first. */
  findings?: Finding[];
  /** What a wallet should do: block, ask for confirmation, or proceed. */
  verdict?: Verdict;
}

export type Outcome =
  | { kind: 'success' }
  | { kind: 'failure'; cause: FailureCause }
  /** The outcome was not predicted, e.g. classic operations, which RPC does not simulate. */
  | { kind: 'unknown'; reason: string };

export interface FailureCause {
  code: CauseCode;
  category: CauseCategory;
  /** One sentence a non-developer can act on. */
  title: string;
  message: string;
  /** What the user can do next. */
  action: string;
  /** Precise, technical description for developers and support. */
  developer: string;
  /** Which operation failed, when known (0-based). */
  operationIndex: number | null;
  /** The raw result code(s) the cause was derived from. */
  resultCodes: string[];
  contractError?: ContractErrorInfo;
  hostError?: HostErrorInfo;
  callSite?: CallSite;
  /** Whether a full replay (Erstt engine) could say more than this analysis. */
  deeperAnalysisAvailable: boolean;
}

export interface ContractErrorInfo {
  contractId: string;
  code: number;
  /** From the contract's spec (`#[contracterror]`), when supplied. */
  name: string | null;
  description: string | null;
}

export interface HostErrorInfo {
  type: string;
  code: string;
  /** The host's diagnostic message, e.g. "failing with contract error". */
  message: string | null;
}

export interface CallSite {
  contractId: string;
  function: string | null;
}

export interface OperationSummary {
  index: number;
  type: string;
  /** Source account of the operation (falls back to the transaction source). */
  source: string;
  /** A sentence describing the operation, e.g. "Pay 250 USDC to GBOB…7RA". */
  summary: string;
  invocation?: {
    contractId: string;
    function: string;
    args: string[];
  };
  /** Who receives value: payments, path payments, account creation and merges. */
  destination?: string;
  /** Changes to who controls the account (set_options). */
  controlChange?: ControlChange;
}

export interface ControlChange {
  masterWeight: number | null;
  signer: { key: string; weight: number } | null;
  thresholds: { low: number | null; medium: number | null; high: number | null } | null;
}

export interface AssetRef {
  /** The token contract (SAC or custom), or `classic:<CODE>:<ISSUER>` / `native` for classic-only data. */
  id: string;
  /** Display code, e.g. "XLM", "USDC". Falls back to a shortened contract ID. */
  code: string;
  issuer: string | null;
  decimals: number | null;
}

export interface AssetDelta {
  account: string;
  asset: AssetRef;
  /** Signed amount in the asset's smallest unit. */
  amount: IntString;
  /** Human amount, when decimals are known. */
  display: string | null;
}

export interface Approval {
  owner: string;
  spender: string;
  asset: AssetRef;
  amount: IntString;
  display: string | null;
  liveUntilLedger: number | null;
}

export interface AuthGrant {
  /** The address whose authorization the entry carries; "source" when it rides on the source account's signature. */
  signer: string;
  credentials: 'source_account' | 'address';
  expirationLedger: number | null;
  root: InvocationNode;
  /** Total number of contract calls this authorization covers, root included. */
  callCount: number;
}

export interface InvocationNode {
  kind: 'contract_call' | 'create_contract' | 'other';
  contractId: string | null;
  function: string | null;
  args: string[];
  children: InvocationNode[];
}

export interface Fees {
  /** Total fee charged in stroops (the outer fee for fee-bump transactions). */
  charged: IntString | null;
  /** The maximum the submitter agreed to pay. */
  max: IntString | null;
  /** The Soroban resource fee declared in the envelope. */
  resource: IntString | null;
  /** Account that paid the fee. */
  payer: string | null;
}
