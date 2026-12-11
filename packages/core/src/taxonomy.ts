// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// The failure taxonomy: a stable list of causes. Codes never change meaning;
// new causes get new codes. Messages take {placeholders} filled by explain().

export type CauseCategory = 'account' | 'asset' | 'market' | 'fee' | 'auth' | 'resource' | 'state' | 'contract' | 'transaction' | 'unknown';

export interface CauseDefinition {
  category: CauseCategory;
  title: string;
  message: string;
  action: string;
}

const define = <T extends Record<string, CauseDefinition>>(t: T) => t;

export const CAUSES = define({
  insufficient_balance: {
    category: 'account',
    title: 'Not enough funds',
    message: 'The account does not hold enough {asset} for this.',
    action: 'Add {asset} to the account, or lower the amount.',
  },
  below_min_reserve: {
    category: 'account',
    title: 'Below the minimum balance',
    message: 'This would leave the account below the XLM it must keep as a reserve.',
    action: 'Add XLM to the account, or remove unused trustlines and offers to free reserve.',
  },
  account_missing: {
    category: 'account',
    title: 'Account does not exist',
    message: 'The {role} account has not been created on the network yet.',
    action: 'Fund the account with XLM first (a create-account payment), then retry.',
  },
  account_entry_limit: {
    category: 'account',
    title: 'Account entry limit reached',
    message: 'The account already has the maximum number of trustlines, offers and data entries.',
    action: 'Remove unused trustlines, offers or data entries, then retry.',
  },
  starting_balance_too_low: {
    category: 'account',
    title: 'Starting balance too low',
    message: 'A new account needs at least 1 XLM to exist.',
    action: 'Send at least 1 XLM when creating the account.',
  },
  account_exists: {
    category: 'account',
    title: 'Account already exists',
    message: 'The account you tried to create already exists.',
    action: 'Send a regular payment to it instead.',
  },
  no_trustline: {
    category: 'asset',
    title: 'Asset not added',
    message: 'The {role} account has not added {asset}, so it cannot hold it.',
    action: 'Add {asset} to the account (a trustline), then retry.',
  },
  trustline_limit: {
    category: 'asset',
    title: 'Asset limit reached',
    message: 'The receiving account cannot hold more {asset}: its trustline limit is full.',
    action: 'Raise the trustline limit or send a smaller amount.',
  },
  not_authorized_asset: {
    category: 'asset',
    title: 'Not authorized for this asset',
    message: 'The issuer of {asset} has not authorized this account to hold or send it.',
    action: 'Ask the asset issuer to authorize the account.',
  },
  slippage_exceeded: {
    category: 'market',
    title: 'Price moved',
    message: 'The trade would have cost more, or returned less, than the limit you set.',
    action: 'Get a fresh quote, or allow a little more slippage, and retry.',
  },
  liquidity_insufficient: {
    category: 'market',
    title: 'Not enough liquidity',
    message: 'There were not enough offers on the market to fill this trade.',
    action: 'Trade a smaller amount, or try another route.',
  },
  offer_not_found: {
    category: 'market',
    title: 'Offer no longer exists',
    message: 'The offer you tried to change or cancel was already filled or removed.',
    action: 'Refresh your open offers and try again.',
  },
  offer_cross_self: {
    category: 'market',
    title: 'Offer would trade with itself',
    message: 'This offer would have matched one of the same account\'s own offers.',
    action: 'Cancel or adjust the existing offer first.',
  },
  bad_sequence: {
    category: 'transaction',
    title: 'Out of date transaction',
    message: 'The transaction was built with a sequence number the account has already used or skipped.',
    action: 'Rebuild the transaction so it uses the account\'s current sequence number.',
  },
  time_bounds: {
    category: 'transaction',
    title: 'Submitted outside its time window',
    message: 'The transaction was only valid for a limited time, and it was submitted {when}.',
    action: 'Build and sign a new transaction.',
  },
  fee_too_low: {
    category: 'fee',
    title: 'Fee too low',
    message: 'The fee offered was below what the network required at the time.',
    action: 'Retry with a higher fee.',
  },
  fee_unaffordable: {
    category: 'fee',
    title: 'Cannot pay the fee',
    message: 'The account paying the fee does not hold enough XLM to cover it.',
    action: 'Add XLM to the fee-paying account.',
  },
  auth_missing_signature: {
    category: 'auth',
    title: 'Missing signature',
    message: 'The transaction does not carry enough valid signatures for the accounts it uses.',
    action: 'Sign with every required key, so each account reaches its threshold.',
  },
  auth_already_used: {
    category: 'auth',
    title: 'Authorization already used',
    message: 'This signed authorization was already used by an earlier transaction, so it cannot be used again.',
    action: 'Sign a fresh request and submit it once.',
  },
  auth_expired: {
    category: 'auth',
    title: 'Authorization expired',
    message: 'The signed authorization was only valid until a certain ledger, and the transaction landed after that.',
    action: 'Sign the request again and submit it promptly.',
  },
  auth_bad_signature: {
    category: 'auth',
    title: 'Signature did not verify',
    message: 'A signature in the authorization does not match the request: it was made by a different key, for a different network, or before the request changed.',
    action: 'Sign the request again with the right account, on the right network.',
  },
  allowance_too_low: {
    category: 'auth',
    title: 'Spending allowance too low',
    message: 'The app is not approved to move this much {asset} from the account.',
    action: 'Approve a higher allowance for the app, or use a smaller amount.',
  },
  auth_failed: {
    category: 'auth',
    title: 'Authorization failed',
    message: 'A contract required an authorization that was missing or invalid.',
    action: 'Sign the request again with the account the contract asked for.',
  },
  resource_limit_exceeded: {
    category: 'resource',
    title: 'Ran out of resources',
    message: 'The contract call used more {resource} than the transaction allowed.',
    action: 'Simulate again to get current resource numbers, then rebuild and retry.',
  },
  resource_fee_too_low: {
    category: 'fee',
    title: 'Resource fee too low',
    message: 'The resource fee did not cover what the call needed, for example storage rent.',
    action: 'Simulate again and rebuild with the returned resource fee.',
  },
  entry_archived: {
    category: 'state',
    title: 'Contract data is archived',
    message: 'Some data this call needs has expired and been archived.',
    action: 'Restore the archived data (a restore operation), then retry.',
  },
  footprint_mismatch: {
    category: 'state',
    title: 'Transaction built for older data',
    message: 'The call needed contract data that the transaction did not declare, usually because state changed after it was simulated.',
    action: 'Simulate again against current state, rebuild, and retry.',
  },
  storage_error: {
    category: 'state',
    title: 'Missing or invalid contract data',
    message: 'The contract tried to read data that does not exist, or was not declared.',
    action: 'Simulate the transaction again against current state before signing.',
  },
  contract_error: {
    category: 'contract',
    title: '{contract} rejected the request',
    message: '{contract} stopped with error {error}{description}.',
    action: 'Check the values you sent against what {contract} expects, then retry.',
  },
  contract_trap: {
    category: 'contract',
    title: 'The contract crashed',
    message: '{contract} hit an unexpected error ({detail}) and stopped.',
    action: 'This is usually a bug or an unexpected input. Contact the app or contract team with this transaction.',
  },
  host_error: {
    category: 'contract',
    title: 'The contract call failed',
    message: 'The network rejected the contract call: {detail}.',
    action: 'Contact the app or contract team with this transaction.',
  },
  malformed: {
    category: 'transaction',
    title: 'Invalid transaction',
    message: 'The transaction was not built correctly ({detail}).',
    action: 'This is an app bug. Report it to the app with this transaction.',
  },
  unknown: {
    category: 'unknown',
    title: 'The transaction failed',
    message: 'The network rejected the transaction ({detail}).',
    action: 'Run a full analysis for details.',
  },
});

export type CauseCode = keyof typeof CAUSES;

export function causeDefinition(code: CauseCode): CauseDefinition {
  return CAUSES[code];
}

/** Fills {placeholders}; unknown placeholders are left out rather than shown raw. */
export function fill(template: string, params: Record<string, string | undefined>): string {
  return template
    .replace(/\{(\w+)\}/g, (_, key: string) => params[key] ?? '')
    .replace(/ {2,}/g, ' ')
    .replace(/\s+([.,])/g, '$1')
    .trim();
}
