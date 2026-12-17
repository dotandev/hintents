// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// The rules engine: turns an analysis into findings a wallet can show before
// a user signs. Rules are pure functions of the analysis and a context the
// caller supplies. A rule that lacks the facts it needs stays silent instead
// of guessing, and every finding carries the evidence it was based on.

import type { AuthGrant, InvocationNode, TransactionAnalysis } from './analysis.js';
import { NATIVE_SAC, type TokenDirectory } from './assets.js';
import { formatAmount, shortAddress } from './xdr.js';

export type Severity = 'info' | 'warn' | 'danger';

export interface Evidence {
  label: string;
  value: string;
}

export interface Finding {
  /** Stable rule ID, e.g. "auth.extra-calls". */
  rule: string;
  severity: Severity;
  /** Only rules precise enough to stop a signature set this. */
  blocking: boolean;
  title: string;
  detail: string;
  evidence: Evidence[];
  action?: string;
}

/** Facts about a contract the caller knows (from the explorer, a catalog, its own lookups). */
export interface ContractFacts {
  name?: string;
  /** SEP-55: true when a build attestation matches the WASM, false when checked and absent. */
  verifiedBuild?: boolean | null;
  /** Who can replace the contract's code. */
  upgradeAuthority?: { kind: 'single_key' | 'multisig' | 'contract' | 'none'; address?: string } | null;
  /** Ledger the contract was deployed in. */
  deployedLedger?: number | null;
}

export interface RuleContext {
  /** The account the user is signing for. Defaults to the fee payer. */
  account?: string;
  /** The current ledger sequence, for expiry and age checks. */
  currentLedger?: number;
  /** Addresses the user has transacted with before (kept by the app, never sent anywhere). */
  knownAddresses?: string[];
  /** Addresses and contracts known to be malicious, with the reason. */
  denylist?: Record<string, string>;
  /** Contracts the integrator trusts; contract.* warnings are skipped for them. */
  allowlist?: string[];
  contracts?: Record<string, ContractFacts>;
  tokens?: TokenDirectory;
  limits?: Partial<Limits>;
}

export interface Limits {
  /** An authorization valid for longer than this (in ledgers) is flagged. Default: about one day. */
  longAuthLedgers: number;
  /** An approval live for longer than this is flagged. Default: about 30 days. */
  longApprovalLedgers: number;
  /** A contract younger than this is "new". Default: about 7 days. */
  newContractLedgers: number;
  /** A maximum fee above this (stroops) is flagged. Default: 10 XLM. */
  highFeeStroops: bigint;
}

/** SEP-41 functions that move or allow moving tokens. */
const TOKEN_FNS = new Set(['transfer', 'transfer_from', 'approve', 'burn', 'burn_from']);

/** About 5 seconds per ledger. */
const LEDGERS_PER_DAY = 17_280;

const DEFAULT_LIMITS: Limits = {
  longAuthLedgers: LEDGERS_PER_DAY,
  longApprovalLedgers: 30 * LEDGERS_PER_DAY,
  newContractLedgers: 7 * LEDGERS_PER_DAY,
  highFeeStroops: 100_000_000n,
};

/** Allowances at or above this many base units are treated as unlimited (i128::MAX and u64::MAX style values). */
const UNLIMITED = 10n ** 30n;

export interface Rule {
  id: string;
  evaluate(a: TransactionAnalysis, ctx: ResolvedContext): Finding[];
}

export interface ResolvedContext extends RuleContext {
  user: string | null;
  limits: Limits;
}

/* --------------------------------------------------------- helpers */

function walk(n: InvocationNode, fn: (n: InvocationNode, depth: number) => void, depth = 0) {
  fn(n, depth);
  for (const c of n.children) walk(c, fn, depth + 1);
}

function invokedContracts(a: TransactionAnalysis): Set<string> {
  const out = new Set<string>();
  for (const op of a.operations) if (op.invocation) out.add(op.invocation.contractId);
  for (const g of a.authorizations) walk(g.root, (n) => n.contractId && out.add(n.contractId));
  return out;
}

const label = (ctx: ResolvedContext, contract: string) =>
  ctx.contracts?.[contract]?.name ?? ctx.tokens?.[contract]?.code ?? (NATIVE_SAC[contract] ? `the ${NATIVE_SAC[contract]} token` : shortAddress(contract));

function tokenAmount(ctx: ResolvedContext, contract: string | null, raw: string): string {
  if (!contract || !/^-?\d+$/.test(raw)) return raw;
  const t = ctx.tokens?.[contract];
  const decimals = t?.decimals ?? (NATIVE_SAC[contract] ? 7 : null);
  const code = t?.code ?? NATIVE_SAC[contract];
  if (decimals === null || !code) return `${raw} units of ${shortAddress(contract)}`;
  return `${formatAmount(raw, decimals)} ${code}`;
}

/** Recipients of value: positive effects on accounts other than the user, and operation destinations. */
function recipients(a: TransactionAnalysis, user: string | null): string[] {
  const out = new Set<string>();
  for (const e of a.effects) if (e.account !== user && !e.amount.startsWith('-')) out.add(e.account);
  for (const op of a.operations) if (op.destination && op.destination !== user) out.add(op.destination);
  return [...out];
}

const trusted = (ctx: ResolvedContext, contract: string) => ctx.allowlist?.includes(contract) ?? false;

/* ----------------------------------------------------------- rules */

export const RULES: Rule[] = [
  {
    id: 'outcome.will-fail',
    evaluate(a) {
      if (a.source !== 'simulation' || a.outcome.kind !== 'failure') return [];
      const c = a.outcome.cause;
      return [{
        rule: this.id, severity: 'danger', blocking: true,
        title: 'This transaction will fail',
        detail: c.message,
        evidence: [{ label: 'Cause', value: c.code }, { label: 'Result', value: c.resultCodes.join(' / ') }],
        action: c.action,
      }];
    },
  },
  {
    id: 'account.merge',
    evaluate(a) {
      return a.operations
        .filter((op) => op.type === 'account_merge')
        .map((op) => ({
          rule: this.id, severity: 'danger' as const, blocking: false,
          title: 'This closes an account',
          detail: `Account ${shortAddress(op.source)} is deleted and all of its XLM goes to ${shortAddress(op.destination ?? '?')}. This cannot be undone.`,
          evidence: [{ label: 'Account closed', value: op.source }, { label: 'XLM sent to', value: op.destination ?? '?' }],
          action: 'Only continue if you meant to close this account.',
        }));
    },
  },
  {
    id: 'account.control-change',
    evaluate(a, ctx) {
      const out: Finding[] = [];
      for (const op of a.operations) {
        const ch = op.controlChange;
        if (!ch) continue;
        const evidence: Evidence[] = [];
        if (ch.signer && ch.signer.weight > 0) evidence.push({ label: 'New signer', value: `${ch.signer.key} (weight ${ch.signer.weight})` });
        if (ch.signer && ch.signer.weight === 0) evidence.push({ label: 'Signer removed', value: ch.signer.key });
        if (ch.masterWeight === 0) evidence.push({ label: 'Account key', value: 'disabled (weight 0)' });
        else if (ch.masterWeight !== null) evidence.push({ label: 'Account key weight', value: String(ch.masterWeight) });
        if (ch.thresholds) evidence.push({ label: 'Thresholds', value: `low ${ch.thresholds.low ?? '-'}, medium ${ch.thresholds.medium ?? '-'}, high ${ch.thresholds.high ?? '-'}` });
        const handsOver = (ch.signer && ch.signer.weight > 0 && ch.signer.key !== ctx.user) || ch.masterWeight === 0;
        out.push({
          rule: this.id, severity: handsOver ? 'danger' : 'warn', blocking: false,
          title: handsOver ? 'This gives control of the account to another key' : 'This changes who can sign for the account',
          detail: `The signers or signing thresholds of ${shortAddress(op.source)} change.`,
          evidence,
          action: 'Check every signer below is a key you control.',
        });
      }
      return out;
    },
  },
  {
    id: 'auth.extra-calls',
    evaluate(a, ctx) {
      const out: Finding[] = [];
      for (const g of a.authorizations) {
        if (g.callCount <= 1 || (ctx.user && g.signer !== ctx.user)) continue;
        const rootContract = g.root.contractId;
        const others: string[] = [];
        walk(g.root, (n, depth) => {
          // Token operations (a swap moving your tokens) are expected and are
          // described by auth.token-movement; only other calls are unusual.
          if (depth > 0 && n.kind === 'contract_call' && n.contractId !== rootContract && !TOKEN_FNS.has(n.function ?? '')) {
            others.push(`${n.function ?? '?'} on ${shortAddress(n.contractId ?? '')}`);
          }
        });
        if (others.length === 0) continue;
        out.push({
          rule: this.id, severity: 'warn', blocking: false,
          title: `Your approval also covers ${others.length} call${others.length > 1 ? 's' : ''} into other contracts`,
          detail: `You approve ${g.root.function ?? 'a call'} on ${label(ctx, rootContract ?? '')}, and the same approval lets it call other contracts as you.`,
          evidence: others.slice(0, 8).map((v, i) => ({ label: `Call ${i + 1}`, value: v })),
          action: 'Make sure you expected each of these calls.',
        });
      }
      return out;
    },
  },
  {
    id: 'auth.token-movement',
    evaluate(a, ctx) {
      const out: Finding[] = [];
      for (const g of a.authorizations) {
        if (ctx.user && g.signer !== ctx.user) continue;
        walk(g.root, (n, depth) => {
          if (depth === 0 || n.kind !== 'contract_call' || !n.function) return;
          const fn = n.function;
          const amountArg = fn === 'transfer' ? n.args[2] : fn === 'approve' ? n.args[2] : fn === 'burn' ? n.args[1] : fn === 'transfer_from' ? n.args[3] : undefined;
          if (amountArg === undefined || n.args[0] !== g.signer) return;
          out.push({
            rule: this.id, severity: 'info', blocking: false,
            title: `${label(ctx, g.root.contractId ?? '')} may ${fn === 'approve' ? 'approve spending of' : fn === 'burn' ? 'burn' : 'move'} ${tokenAmount(ctx, n.contractId, amountArg)} from your account`,
            detail: 'Your approval includes this token operation, made on your behalf by the contract you are calling.',
            evidence: [{ label: 'Token call', value: `${fn}(${n.args.join(', ')})` }, { label: 'Token contract', value: n.contractId ?? '?' }],
          });
        });
      }
      return out;
    },
  },
  {
    id: 'auth.long-lived',
    evaluate(a, ctx) {
      if (ctx.currentLedger === undefined) return [];
      return a.authorizations
        .filter((g) => g.expirationLedger !== null && g.expirationLedger - (ctx.currentLedger ?? 0) > ctx.limits.longAuthLedgers)
        .map((g: AuthGrant) => {
          const days = Math.round(((g.expirationLedger ?? 0) - (ctx.currentLedger ?? 0)) / LEDGERS_PER_DAY);
          return {
            rule: this.id, severity: 'warn' as const, blocking: false,
            title: `This approval stays valid for about ${days} day${days === 1 ? '' : 's'}`,
            detail: 'Anyone holding this signed approval can submit it until it expires.',
            evidence: [{ label: 'Valid until ledger', value: String(g.expirationLedger) }, { label: 'Current ledger', value: String(ctx.currentLedger) }],
            action: 'Prefer approvals that expire within minutes.',
          };
        });
    },
  },
  {
    id: 'approval.unlimited',
    evaluate(a, ctx) {
      return a.approvals
        .filter((ap) => BigInt(ap.amount) >= UNLIMITED)
        .map((ap) => ({
          rule: this.id, severity: 'danger' as const, blocking: false,
          title: `Unlimited ${ap.asset.code} spending for ${label(ctx, ap.spender)}`,
          detail: `${shortAddress(ap.spender)} could move all of your ${ap.asset.code}, now and later, without asking again.`,
          evidence: [{ label: 'Spender', value: ap.spender }, { label: 'Amount', value: ap.amount }],
          action: 'Approve only the amount this action needs.',
        }));
    },
  },
  {
    id: 'approval.long-lived',
    evaluate(a, ctx) {
      if (ctx.currentLedger === undefined) return [];
      return a.approvals
        .filter((ap) => ap.liveUntilLedger !== null && ap.liveUntilLedger - (ctx.currentLedger ?? 0) > ctx.limits.longApprovalLedgers)
        .map((ap) => ({
          rule: this.id, severity: 'warn' as const, blocking: false,
          title: `${ap.asset.code} approval lasts about ${Math.round(((ap.liveUntilLedger ?? 0) - (ctx.currentLedger ?? 0)) / LEDGERS_PER_DAY)} days`,
          detail: `${shortAddress(ap.spender)} can keep spending until ledger ${ap.liveUntilLedger}.`,
          evidence: [{ label: 'Live until ledger', value: String(ap.liveUntilLedger) }],
          action: 'Prefer short-lived approvals, and revoke ones you no longer need.',
        }));
    },
  },
  {
    id: 'approval.granted',
    evaluate(a, ctx) {
      return a.approvals
        .filter((ap) => BigInt(ap.amount) < UNLIMITED && BigInt(ap.amount) > 0n)
        .map((ap) => ({
          rule: this.id, severity: 'info' as const, blocking: false,
          title: `${label(ctx, ap.spender)} can later spend up to ${ap.display ?? ap.amount} ${ap.asset.code}`,
          detail: 'An approval lets the spender move tokens later without another signature from you.',
          evidence: [{ label: 'Spender', value: ap.spender }],
        }));
    },
  },
  {
    id: 'denylist.contract',
    evaluate(a, ctx) {
      if (!ctx.denylist) return [];
      return [...invokedContracts(a)]
        .filter((c) => ctx.denylist?.[c])
        .map((c) => ({
          rule: this.id, severity: 'danger' as const, blocking: true,
          title: 'This contract is reported as malicious',
          detail: ctx.denylist?.[c] ?? '',
          evidence: [{ label: 'Contract', value: c }],
          action: 'Do not sign.',
        }));
    },
  },
  {
    id: 'denylist.recipient',
    evaluate(a, ctx) {
      if (!ctx.denylist) return [];
      return recipients(a, ctx.user)
        .filter((r) => ctx.denylist?.[r])
        .map((r) => ({
          rule: this.id, severity: 'danger' as const, blocking: true,
          title: 'Funds would go to an address reported as malicious',
          detail: ctx.denylist?.[r] ?? '',
          evidence: [{ label: 'Recipient', value: r }],
          action: 'Do not sign.',
        }));
    },
  },
  {
    id: 'contract.unverified',
    evaluate(a, ctx) {
      return [...invokedContracts(a)]
        .filter((c) => !trusted(ctx, c) && !NATIVE_SAC[c] && ctx.contracts?.[c]?.verifiedBuild === false)
        .map((c) => ({
          rule: this.id, severity: 'warn' as const, blocking: false,
          title: `${label(ctx, c)} has no verified build`,
          detail: 'Nothing links this contract\'s code to published source (SEP-55), so you cannot see what it does.',
          evidence: [{ label: 'Contract', value: c }],
          action: 'Continue only if you trust the app that sent you here.',
        }));
    },
  },
  {
    id: 'contract.single-key-upgrade',
    evaluate(a, ctx) {
      return [...invokedContracts(a)]
        .filter((c) => !trusted(ctx, c) && ctx.contracts?.[c]?.upgradeAuthority?.kind === 'single_key')
        .map((c) => ({
          rule: this.id, severity: 'warn' as const, blocking: false,
          title: `One key can replace ${label(ctx, c)}'s code`,
          detail: 'Its owner can change what the contract does at any time, including after you approve it.',
          evidence: [{ label: 'Upgrade key', value: ctx.contracts?.[c]?.upgradeAuthority?.address ?? 'unknown' }],
        }));
    },
  },
  {
    id: 'contract.new',
    evaluate(a, ctx) {
      if (ctx.currentLedger === undefined) return [];
      return [...invokedContracts(a)]
        .filter((c) => {
          const at = ctx.contracts?.[c]?.deployedLedger;
          return !trusted(ctx, c) && typeof at === 'number' && (ctx.currentLedger ?? 0) - at < ctx.limits.newContractLedgers;
        })
        .map((c) => ({
          rule: this.id, severity: 'warn' as const, blocking: false,
          title: `${label(ctx, c)} was deployed recently`,
          detail: 'New contracts have little history. Scams often use freshly deployed contracts.',
          evidence: [{ label: 'Deployed in ledger', value: String(ctx.contracts?.[c]?.deployedLedger) }],
        }));
    },
  },
  {
    id: 'address.lookalike',
    evaluate(a, ctx) {
      const known = ctx.knownAddresses ?? [];
      if (known.length === 0) return [];
      const out: Finding[] = [];
      for (const r of recipients(a, ctx.user)) {
        if (known.includes(r)) continue;
        const twin = known.find((k) => k !== r && k[0] === r[0] && k.slice(1, 5) === r.slice(1, 5) && k.slice(-4) === r.slice(-4));
        if (!twin) continue;
        out.push({
          rule: this.id, severity: 'danger', blocking: false,
          title: 'The recipient looks like an address you know, but is a different one',
          detail: `${shortAddress(r)} matches the start and end of ${shortAddress(twin)}. Address-poisoning scams rely on this.`,
          evidence: [{ label: 'Recipient', value: r }, { label: 'Address you know', value: twin }],
          action: 'Compare the full address before you sign.',
        });
      }
      return out;
    },
  },
  {
    id: 'address.first-time',
    evaluate(a, ctx) {
      const known = ctx.knownAddresses ?? [];
      if (known.length === 0) return [];
      return recipients(a, ctx.user)
        .filter((r) => !known.includes(r) && !r.startsWith('C'))
        .map((r) => ({
          rule: this.id, severity: 'info' as const, blocking: false,
          title: 'First time sending to this address',
          detail: `You have not sent anything to ${shortAddress(r)} before.`,
          evidence: [{ label: 'Recipient', value: r }],
        }));
    },
  },
  {
    id: 'effects.unrecognized',
    evaluate(a) {
      if (a.unrecognizedEvents === 0) return [];
      return [{
        rule: this.id, severity: 'info', blocking: false,
        title: `${a.unrecognizedEvents} event${a.unrecognizedEvents > 1 ? 's' : ''} could not be described`,
        detail: 'The contract emitted events Erstt does not recognize. Token movements above are complete; these are other effects.',
        evidence: [],
      }];
    },
  },
  {
    id: 'fee.high',
    evaluate(a, ctx) {
      if (a.fees.max === null || BigInt(a.fees.max) <= ctx.limits.highFeeStroops) return [];
      return [{
        rule: this.id, severity: 'warn', blocking: false,
        title: `You agree to pay up to ${formatAmount(a.fees.max, 7)} XLM in fees`,
        detail: 'The network usually charges far less, but this is the most it can take.',
        evidence: [{ label: 'Maximum fee', value: `${a.fees.max} stroops` }],
        action: 'If this seems high, ask the app to lower the fee limit.',
      }];
    },
  },
];

const ORDER: Record<Severity, number> = { danger: 0, warn: 1, info: 2 };

/** Runs the rules over an analysis. Findings come back most severe first. */
export function evaluateRisks(a: TransactionAnalysis, context: RuleContext = {}, rules: Rule[] = RULES): Finding[] {
  const user = context.account ?? a.fees.payer ?? a.operations[0]?.source ?? null;
  const ctx: ResolvedContext = { ...context, user, limits: { ...DEFAULT_LIMITS, ...context.limits } };
  const findings = rules.flatMap((r) => r.evaluate(a, ctx));
  return findings.sort((x, y) => ORDER[x.severity] - ORDER[y.severity]);
}

export type Verdict = 'block' | 'confirm' | 'proceed';

/**
 * What a wallet should do with the findings: block on blocking findings,
 * ask for an extra confirmation on danger or warn, and proceed otherwise.
 */
export function verdict(findings: Finding[]): Verdict {
  if (findings.some((f) => f.blocking)) return 'block';
  if (findings.some((f) => f.severity === 'danger' || f.severity === 'warn')) return 'confirm';
  return 'proceed';
}

