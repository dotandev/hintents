// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// One-tap fixes: for a failure with a mechanical fix, build the corrected
// transaction(s), unsigned, and check them by simulation before offering
// them. The SDK never signs; the wallet shows each step and the user signs.

import type { CauseCode, TransactionAnalysis } from '@erstt/core';
import { Account, Asset, FeeBumpTransaction, Networks, Operation, TransactionBuilder, rpc, xdr, type Transaction } from '@stellar/stellar-sdk';

export interface FixStep {
  /** Why this transaction is part of the fix, e.g. "Restore the archived contract data". */
  purpose: string;
  /** The unsigned transaction to sign and submit, in order. */
  xdr: string;
}

export type FixProposal =
  | {
      fixable: true;
      cause: CauseCode;
      title: string;
      description: string;
      steps: FixStep[];
      /** True when the final transaction simulated successfully. Classic transactions cannot be simulated. */
      verified: boolean;
      notes: string[];
    }
  | {
      fixable: false;
      cause: CauseCode | null;
      /** Who has to act, and how, when no transaction from this account can fix it. */
      reason: string;
    };

/** What the fix builder needs from the client: RPC access and the network. */
export interface FixRuntime {
  network: string;
  rpc<T>(method: string, params?: unknown): Promise<T>;
}

const PASSPHRASES: Record<string, string> = {
  mainnet: Networks.PUBLIC,
  testnet: Networks.TESTNET,
  futurenet: Networks.FUTURENET,
};

const RETRY: CauseCode[] = ['bad_sequence', 'time_bounds', 'fee_too_low', 'resource_limit_exceeded', 'resource_fee_too_low', 'footprint_mismatch', 'entry_archived'];

const NOT_FIXABLE: Partial<Record<CauseCode, string>> = {
  insufficient_balance: 'The account needs more of the asset. Add funds, or send a smaller amount.',
  below_min_reserve: 'The account needs more XLM to cover its reserve. Add XLM, or remove unused trustlines and offers.',
  starting_balance_too_low: 'Send at least 1 XLM when creating an account.',
  account_missing: 'The other account does not exist yet. It has to be created (funded with XLM) first.',
  trustline_limit: 'The recipient has to raise its trustline limit for this asset.',
  not_authorized_asset: 'The asset issuer has to authorize the account.',
  slippage_exceeded: 'Get a fresh quote from the app; the price has moved.',
  liquidity_insufficient: 'Trade a smaller amount, or use another route.',
  account_entry_limit: 'Remove unused trustlines, offers or data entries from the account.',
  fee_unaffordable: 'Add XLM to the account that pays the fee.',
  offer_not_found: 'Refresh your open offers in the app.',
  auth_already_used: 'Ask the app for a fresh authorization request.',
  auth_expired: 'Ask the app for a fresh authorization request, and sign and submit it promptly.',
  auth_bad_signature: 'Sign the request again with the right account, on the right network.',
};

/** Proposes a fix for a failed analysis of `envelopeXdr`, or explains why there is none. */
export async function proposeFix(runtime: FixRuntime, envelopeXdr: string, analysis: TransactionAnalysis): Promise<FixProposal> {
  if (analysis.outcome.kind !== 'failure') return { fixable: false, cause: null, reason: 'The transaction did not fail, so there is nothing to fix.' };
  const cause = analysis.outcome.cause;
  const passphrase = PASSPHRASES[runtime.network];
  if (!passphrase) return { fixable: false, cause: cause.code, reason: `Fixes are not available for network "${runtime.network}".` };

  // The trustline is the user's to add when they are the sender, or when they
  // are also the destination (a path payment into an asset they have not added).
  const failedOp = cause.operationIndex !== null ? analysis.operations[cause.operationIndex] : undefined;
  const toSelf = failedOp?.destination !== undefined && failedOp.destination === failedOp.source;
  const missingOwnTrustline =
    cause.code === 'no_trustline' &&
    (toSelf || cause.message.includes('sending') || cause.resultCodes.some((c) => /src_no_trust|sell_no_trust|buy_no_trust|Error\(contract, 13\)/.test(c)));
  if (cause.code === 'no_trustline' && !missingOwnTrustline) {
    return { fixable: false, cause: cause.code, reason: 'The recipient has not added this asset. They have to add it (a trustline) before they can receive it.' };
  }
  if (!RETRY.includes(cause.code) && !missingOwnTrustline) {
    return { fixable: false, cause: cause.code, reason: NOT_FIXABLE[cause.code] ?? 'This failure has no automatic fix. The explanation above says what to do.' };
  }

  // Rebuild from the inner transaction: a fee bump's outer layer is the app's, not the user's.
  const parsed = TransactionBuilder.fromXDR(envelopeXdr, passphrase);
  const inner: Transaction = parsed instanceof FeeBumpTransaction ? parsed.innerTransaction : parsed;
  const notes: string[] = [];
  const sequence = await accountSequence(runtime, inner.source);

  // Per-operation base fee: the original, raised to the network's current p90 when the fee was the problem.
  let baseFee = Math.max(100, Math.floor(Number(inner.fee) / Math.max(1, inner.operations.length)));
  if (cause.code === 'fee_too_low') {
    const stats = await runtime.rpc<{ inclusionFee?: { p90?: string }; sorobanInclusionFee?: { p90?: string } }>('getFeeStats').catch(() => null);
    const p90 = Number((isSoroban(inner) ? stats?.sorobanInclusionFee?.p90 : stats?.inclusionFee?.p90) ?? 0);
    if (p90 > baseFee) {
      notes.push(`Fee raised from ${baseFee} to ${p90} stroops per operation, the network's current 90th percentile.`);
      baseFee = p90;
    }
  }

  const builder = TransactionBuilder.cloneFrom(inner, { fee: String(baseFee), networkPassphrase: passphrase });
  const mutable = builder as unknown as { source: Account; timebounds: unknown; sorobanData: unknown };
  mutable.timebounds = null;
  mutable.sorobanData = null;
  builder.setTimeout(300);

  if (missingOwnTrustline) {
    const asset = failedAsset(inner, cause.operationIndex);
    if (!asset) return { fixable: false, cause: cause.code, reason: 'Add the asset to the account (a trustline), then retry.' };
    const opSource = cause.operationIndex !== null ? inner.operations[cause.operationIndex]?.source : undefined;
    builder.addOperationAt(Operation.changeTrust({ asset, ...(opSource ? { source: opSource } : {}) }), 0);
    notes.push(`Adds ${asset.getCode()} to the account first. This reserves 0.5 XLM while the trustline exists.`);
  }

  const steps: FixStep[] = [];
  let verified = false;

  if (isSoroban(inner)) {
    // Fresh simulation: current resources, footprint, and authorization.
    // build() advances the builder's source account, so set it before each build.
    mutable.source = new Account(inner.source, sequence);
    const draft = builder.build();
    const raw = await runtime.rpc<rpc.Api.RawSimulateTransactionResponse>('simulateTransaction', { transaction: draft.toXDR() });
    const sim = rpc.parseRawSimulation(raw);
    if (rpc.Api.isSimulationError(sim)) {
      return { fixable: false, cause: cause.code, reason: `Retrying would still fail: ${firstLine(sim.error)}` };
    }
    let final = draft;
    if (rpc.Api.isSimulationRestore(sim)) {
      const restore = new TransactionBuilder(new Account(inner.source, sequence), { fee: String(baseFee), networkPassphrase: passphrase })
        .setSorobanData(sim.restorePreamble.transactionData.build())
        .addOperation(Operation.restoreFootprint({}))
        .setTimeout(300)
        .build();
      // The restore pays its resource fee on top of the base fee.
      steps.push({ purpose: 'Restore the archived contract data', xdr: bumpFee(restore, sim.restorePreamble.minResourceFee, passphrase) });
      mutable.source = new Account(inner.source, (BigInt(sequence) + 1n).toString());
      final = builder.build();
      notes.push('Two transactions: the first restores the archived data, the second retries your call. Sign them in order.');
      notes.push('The retry is checked again after the restore lands.');
    }
    const assembled = rpc.assembleTransaction(final, sim).build();
    steps.push({ purpose: 'Retry with current resources and sequence number', xdr: assembled.toXDR() });
    verified = !rpc.Api.isSimulationRestore(sim);
  } else {
    mutable.source = new Account(inner.source, sequence);
    steps.push({ purpose: missingOwnTrustline ? 'Add the asset, then retry' : 'Retry with the current sequence number', xdr: builder.build().toXDR() });
    notes.push('Classic transactions cannot be simulated, so this fix is built but not pre-checked.');
  }

  return {
    fixable: true,
    cause: cause.code,
    title: missingOwnTrustline ? 'Add the asset and retry' : cause.code === 'entry_archived' ? 'Restore the data and retry' : 'Retry with fresh values',
    description: describe(cause.code, missingOwnTrustline),
    steps,
    verified,
    notes,
  };
}

function describe(code: CauseCode, trustline: boolean): string {
  if (trustline) return 'Adds the missing asset to your account, then sends the same operations again.';
  switch (code) {
    case 'bad_sequence':
    case 'time_bounds':
      return 'Rebuilds the same operations with your account\'s current sequence number and a fresh five-minute window.';
    case 'fee_too_low':
      return 'Rebuilds the same operations with a fee the network currently accepts.';
    case 'entry_archived':
      return 'Restores the archived contract data, then retries the same call.';
    default:
      return 'Simulates the same call against current state and rebuilds it with the resources it needs now.';
  }
}

function isSoroban(tx: Transaction): boolean {
  return tx.operations.some((op) => op.type === 'invokeHostFunction' || op.type === 'extendFootprintTtl' || op.type === 'restoreFootprint');
}

/** The asset of the failed operation, for adding the missing trustline. */
function failedAsset(tx: Transaction, index: number | null): Asset | null {
  const op = (index !== null ? tx.operations[index] : tx.operations[0]) as unknown as Record<string, unknown> | undefined;
  // A path payment to yourself needs the destination asset; others need the asset they send.
  const toSelf = op?.destination !== undefined && op.destination === (op.source ?? tx.source);
  const a = ((toSelf ? op?.destAsset : undefined) ?? op?.asset ?? op?.sendAsset ?? op?.selling ?? op?.line) as Asset | undefined;
  return a instanceof Asset && !a.isNative() ? a : null;
}

/** The sequence number the account's next transaction must build on. */
async function accountSequence(runtime: FixRuntime, account: string): Promise<string> {
  const key = xdr.LedgerKey.fromJson({ account: { account_id: account } } as never).toXdr('base64');
  const res = await runtime.rpc<{ entries?: { xdr: string }[] | null }>('getLedgerEntries', { keys: [key] });
  const entry = res.entries?.[0];
  if (!entry) throw new Error(`Account ${account} does not exist on ${runtime.network}.`);
  const json = xdr.LedgerEntryData.fromXdr(entry.xdr, 'base64').toJson() as { account?: { seq_num?: string } };
  const seq = json.account?.seq_num;
  if (!seq) throw new Error(`Could not read the sequence number of ${account}.`);
  return seq;
}

/** Adds the restore's resource fee to its envelope fee. */
function bumpFee(tx: Transaction, resourceFee: string, passphrase: string): string {
  const builder = TransactionBuilder.cloneFrom(tx, { fee: String(Number(tx.fee) + Number(resourceFee)), networkPassphrase: passphrase });
  (builder as unknown as { source: Account }).source = new Account(tx.source, (BigInt(tx.sequence) - 1n).toString());
  return builder.build().toXDR();
}

const firstLine = (s: string) => s.split('\n')[0]?.slice(0, 200) ?? s;
