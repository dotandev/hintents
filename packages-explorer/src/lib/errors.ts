// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// Plain-language explanations for Stellar result codes and Soroban host
// errors (ScError). Wording follows the stellar-core / soroban-env-host
// definitions; "likely cause" lines describe the most common way each one is
// hit in practice, so they are phrased as likely, not certain.

export interface Explanation {
  title: string;
  explanation: string;
  likelyCause?: string;
}

const humanize = (code: string) => {
  const s = code.replace(/^(tx|op)_/, '').replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/* --------------------------------------------------------- tx results */

const TX_RESULTS: Record<string, string> = {
  tx_success: 'Every operation succeeded.',
  tx_failed: 'The transaction was included in a ledger, but at least one operation failed, so none of its changes were applied. The fee was still charged.',
  tx_fee_bump_inner_success: 'The fee-bumped inner transaction succeeded.',
  tx_fee_bump_inner_failed: 'The fee bump was valid, but the inner transaction failed, so none of its changes were applied.',
  tx_too_early: 'The ledger closed before the transaction’s minimum time bound.',
  tx_too_late: 'The transaction’s time bounds expired before it was included.',
  tx_missing_operation: 'The transaction has no operations.',
  tx_bad_seq: 'The sequence number does not match the source account’s next sequence number.',
  tx_bad_auth: 'Signatures are missing, invalid, or do not meet the account’s thresholds.',
  tx_insufficient_balance: 'Paying the fee would take the source account below its minimum reserve.',
  tx_no_account: 'The source account does not exist.',
  tx_insufficient_fee: 'The fee is below the minimum the network required for this ledger.',
  tx_bad_auth_extra: 'The transaction carries signatures that are not needed.',
  tx_internal_error: 'stellar-core hit an internal error while applying the transaction.',
  tx_not_supported: 'The transaction uses a feature this protocol version does not support.',
  tx_bad_sponsorship: 'A sponsorship was begun but never ended (or the reverse).',
  tx_bad_min_seq_age_or_gap: 'The minimum sequence age or ledger gap precondition was not met.',
  tx_malformed: 'The transaction is malformed.',
  tx_soroban_invalid: 'The Soroban resources or footprint declared by the transaction are invalid.',
};

export function explainTxResult(code: string): Explanation {
  return { title: humanize(code), explanation: TX_RESULTS[code] ?? 'See the Stellar transaction result codes for details.' };
}

/* --------------------------------------------------------- op results */

const OP_RESULTS: Record<string, string> = {
  // generic
  op_bad_auth: 'The operation’s source account did not authorise it (signature missing or under threshold).',
  op_no_account: 'The operation’s source account does not exist.',
  op_not_supported: 'The operation is not supported by this protocol version.',
  op_too_many_subentries: 'The account already has the maximum number of subentries.',
  op_exceeded_work_limit: 'The operation did too much work.',
  op_too_many_sponsoring: 'The account sponsors too many entries.',
  // invoke_host_function / soroban
  trapped:
    'The contract call failed while running: the host or the contract raised an error. The host error below says which.',
  resource_limit_exceeded:
    'The call used more CPU instructions, memory or ledger I/O than the transaction declared in its Soroban resources.',
  entry_archived: 'The call touched a ledger entry that is archived. It has to be restored before it can be used.',
  insufficient_refundable_fee:
    'The refundable part of the resource fee could not cover the rent and event costs the call actually incurred.',
  malformed: 'The operation is malformed.',
  // classic, common
  underfunded: 'The source account does not hold enough of the asset (after reserves and liabilities).',
  src_no_trust: 'The source account has no trustline for the asset.',
  src_not_authorized: 'The source account is not authorised by the issuer to send this asset.',
  no_destination: 'The destination account does not exist.',
  no_trust: 'The destination account has no trustline for the asset.',
  not_authorized: 'The destination is not authorised by the issuer to hold this asset.',
  line_full: 'The destination’s trustline limit would be exceeded.',
  no_issuer: 'The asset’s issuer account does not exist.',
  low_reserve: 'The account would drop below its minimum XLM reserve.',
  already_exist: 'The account being created already exists.',
  cross_self: 'The offer would cross another offer from the same account.',
  over_sendmax: 'The path payment would cost more than the send maximum.',
  under_destmin: 'The path payment would deliver less than the destination minimum.',
  too_few_offers: 'There is not enough liquidity along the path.',
  invalid_limit: 'The trustline limit is below the current balance or liabilities.',
};

export function explainOpResult(opType: string, code: string): Explanation {
  return {
    title: `${humanize(opType)}: ${humanize(code).toLowerCase()}`,
    explanation: OP_RESULTS[code] ?? (code === 'success' ? 'The operation succeeded.' : 'See the Stellar operation result codes.'),
  };
}

/* -------------------------------------------------------- host errors */

const TYPE_LABEL: Record<string, string> = {
  contract: 'Contract',
  wasm_vm: 'WasmVm',
  context: 'Context',
  storage: 'Storage',
  object: 'Object',
  crypto: 'Crypto',
  events: 'Events',
  budget: 'Budget',
  value: 'Value',
  auth: 'Auth',
};

const CODE_LABEL: Record<string, string> = {
  arith_domain: 'ArithDomain',
  index_bounds: 'IndexBounds',
  invalid_input: 'InvalidInput',
  missing_value: 'MissingValue',
  existing_value: 'ExistingValue',
  exceeded_limit: 'ExceededLimit',
  invalid_action: 'InvalidAction',
  internal_error: 'InternalError',
  unexpected_type: 'UnexpectedType',
  unexpected_size: 'UnexpectedSize',
};

const SPECIFIC: Record<string, Explanation> = {
  'storage:exceeded_limit': {
    title: 'Ledger access outside the footprint',
    explanation:
      'The contract read or wrote a ledger entry that is not in the transaction’s footprint, or exceeded the declared read/write limits.',
    likelyCause:
      'The footprint came from a simulation that took a different path than the real call (state changed in between). Simulate again right before submitting.',
  },
  'storage:missing_value': {
    title: 'Missing storage value',
    explanation: 'The contract asked for a storage key that does not exist.',
    likelyCause: 'A get(...).unwrap() or expect on a key that was never set, was removed, or expired (temporary storage).',
  },
  'budget:exceeded_limit': {
    title: 'Resource limit exceeded',
    explanation:
      'The call went over a limit: the CPU instructions, memory or ledger read/write bytes declared in the transaction, or a network-wide cap. The host message below names which one.',
    likelyCause:
      'The declared resources came from a simulation of a cheaper path, or the call now processes more data than when it was simulated. Re-simulate right before submitting and add headroom.',
  },
  'auth:invalid_action': {
    title: 'Authorization failed',
    explanation: 'A require_auth check failed: the needed authorization entry or signature is missing, invalid or expired.',
    likelyCause:
      'The signer did not sign the auth entry, the signature expired (signature_expiration_ledger), or the invocation does not match what was signed.',
  },
  'wasm_vm:invalid_action': {
    title: 'Contract trapped',
    explanation: 'The contract’s WebAssembly hit a trap: a panic, an unreachable instruction or a failed assertion.',
    likelyCause: 'A panic! or unwrap/expect on None or Err inside the contract.',
  },
  'value:invalid_input': {
    title: 'Invalid value',
    explanation: 'A value passed to the host had the wrong shape or was out of range.',
    likelyCause: 'Arguments that do not match the function’s types, or (with entry_archived) an archived entry being read.',
  },
  'object:arith_domain': {
    title: 'Arithmetic error',
    explanation: 'An arithmetic operation on a host number overflowed or divided by zero.',
  },
  'context:invalid_action': {
    title: 'Invalid call context',
    explanation: 'The host function is not allowed in the current context.',
  },
};

const TYPE_TEXT: Record<string, string> = {
  wasm_vm: 'The contract’s WebAssembly failed while running.',
  context: 'The host call context was invalid.',
  storage: 'A ledger storage operation failed.',
  object: 'A host object (number, vector, map, bytes) operation failed.',
  crypto: 'A cryptographic operation (signature check, hash) failed.',
  events: 'Publishing an event failed.',
  budget: 'The CPU or memory budget was exceeded.',
  value: 'A value was invalid.',
  auth: 'An authorization check failed.',
};

const CODE_TEXT: Record<string, string> = {
  arith_domain: 'arithmetic overflow or division by zero',
  index_bounds: 'an index out of bounds',
  invalid_input: 'invalid input',
  missing_value: 'a missing value',
  existing_value: 'a value that already exists',
  exceeded_limit: 'a limit was exceeded',
  invalid_action: 'an action that is not allowed',
  internal_error: 'an internal host error',
  unexpected_type: 'a value of the wrong type',
  unexpected_size: 'a value of the wrong size',
};

/** "Error(Storage, ExceededLimit)" as the Rust host prints it. */
export function hostErrorLabel(type: string, code: string | number): string {
  const t = TYPE_LABEL[type] ?? type;
  const c = typeof code === 'number' ? `#${code}` : (CODE_LABEL[code] ?? code);
  return `Error(${t}, ${c})`;
}

export function explainHostError(type: string, code: string | number): Explanation {
  if (type === 'contract') {
    return {
      title: `Contract error #${code}`,
      explanation: 'The contract returned one of its own error codes.',
    };
  }
  const specific = SPECIFIC[`${type}:${code}`];
  if (specific) return specific;
  const codeText = typeof code === 'string' ? CODE_TEXT[code] : undefined;
  return {
    title: hostErrorLabel(type, code),
    explanation: `${TYPE_TEXT[type] ?? 'The host reported an error.'}${codeText ? ` Reason: ${codeText}.` : ''}`,
  };
}
