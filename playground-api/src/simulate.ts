// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'crypto';
import { Address, Keypair, Operation, xdr } from '@stellar/stellar-base';
import { decodeScValBase64 } from './scval';
import type { Budget, DecodedValue, EventOut, RuntimeError, RuntimeErrorKind, StackFrameOut } from './types';

// How a freshly compiled contract is run through erst-sim.
//
// erst-sim replays transactions: it takes a TransactionEnvelope plus the
// ledger entries the transaction reads, and executes the envelope's
// InvokeHostFunction operations on a soroban-env-host 27 Host. There is no
// deployment step, so the playground writes the ledger state a deployed
// contract would have:
//
//   ContractCode(sha256(wasm))           -> the wasm
//   ContractData(contract, Instance)      -> executable = Wasm(sha256(wasm))
//   TTL entries for both                  -> live well past the replay ledger
//
// and an envelope with one InvokeContract(contract, function, args) op.
// Storage is footprint-enforcing (every injected entry is read-write), so a
// contract can read and write its instance storage, but creating a brand-new
// persistent or temporary key fails with a storage error. The templates use
// instance storage for that reason.

export const REPLAY_LEDGER_SEQUENCE = 1_000;
export const REPLAY_TIMESTAMP = 1_767_225_600; // 2026-01-01T00:00:00Z
const LIVE_UNTIL = REPLAY_LEDGER_SEQUENCE + 500_000;

/** Fixed contract id: sha256("erst-playground/contract"). */
export const PLAYGROUND_CONTRACT_ID = createHash('sha256').update('erst-playground/contract').digest();
const SOURCE_ACCOUNT = Keypair.fromRawEd25519Seed(createHash('sha256').update('erst-playground/source').digest());

function sha256(buf: Buffer): Buffer {
  return createHash('sha256').update(buf).digest();
}

function ttlPair(key: xdr.LedgerKey): [xdr.LedgerKey, xdr.LedgerEntry] {
  const keyHash = sha256(key.toXDR());
  return [
    xdr.LedgerKey.ttl(new xdr.LedgerKeyTtl({ keyHash })),
    new xdr.LedgerEntry({
      lastModifiedLedgerSeq: REPLAY_LEDGER_SEQUENCE - 1,
      data: xdr.LedgerEntryData.ttl(new xdr.TtlEntry({ keyHash, liveUntilLedgerSeq: LIVE_UNTIL })),
      ext: new xdr.LedgerEntryExt(0),
    }),
  ];
}

export interface SimRequest {
  envelope_xdr: string;
  result_meta_xdr: string;
  ledger_entries: Record<string, string>;
  contract_wasm: string;
  enable_optimization_advisor: boolean;
  no_cache: boolean;
  ledger_sequence: number;
  ledger_timestamp: number;
}

export function buildSimRequest(wasm: Buffer, fn: string, args: xdr.ScVal[]): SimRequest {
  const wasmHash = sha256(wasm);
  const contract = Address.contract(PLAYGROUND_CONTRACT_ID);
  const contractScAddress = contract.toScAddress();

  const codeKey = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: wasmHash }));
  const codeEntry = new xdr.LedgerEntry({
    lastModifiedLedgerSeq: REPLAY_LEDGER_SEQUENCE - 1,
    data: xdr.LedgerEntryData.contractCode(
      new xdr.ContractCodeEntry({ ext: new xdr.ContractCodeEntryExt(0), hash: wasmHash, code: wasm }),
    ),
    ext: new xdr.LedgerEntryExt(0),
  });

  const instanceKey = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: contractScAddress,
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
    }),
  );
  const instanceEntry = new xdr.LedgerEntry({
    lastModifiedLedgerSeq: REPLAY_LEDGER_SEQUENCE - 1,
    data: xdr.LedgerEntryData.contractData(
      new xdr.ContractDataEntry({
        ext: new xdr.ExtensionPoint(0),
        contract: contractScAddress,
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent(),
        val: xdr.ScVal.scvContractInstance(
          new xdr.ScContractInstance({
            executable: xdr.ContractExecutable.contractExecutableWasm(wasmHash),
            storage: null,
          }),
        ),
      }),
    ),
    ext: new xdr.LedgerEntryExt(0),
  });

  const entries: Array<[xdr.LedgerKey, xdr.LedgerEntry]> = [
    [codeKey, codeEntry],
    ttlPair(codeKey),
    [instanceKey, instanceEntry],
    ttlPair(instanceKey),
  ];
  const ledger_entries: Record<string, string> = {};
  for (const [k, e] of entries) ledger_entries[k.toXDR('base64')] = e.toXDR('base64');

  const op = Operation.invokeContractFunction({ contract: contract.toString(), function: fn, args });
  const tx = new xdr.Transaction({
    sourceAccount: xdr.MuxedAccount.keyTypeEd25519(SOURCE_ACCOUNT.rawPublicKey()),
    fee: 10_000_000,
    seqNum: xdr.Int64.fromString('1'),
    cond: xdr.Preconditions.precondNone(),
    memo: xdr.Memo.memoNone(),
    operations: [op],
    ext: new xdr.TransactionExt(0),
  });
  const envelope = xdr.TransactionEnvelope.envelopeTypeTx(new xdr.TransactionV1Envelope({ tx, signatures: [] }));

  return {
    envelope_xdr: envelope.toXDR('base64'),
    result_meta_xdr: '',
    ledger_entries,
    contract_wasm: wasm.toString('base64'),
    enable_optimization_advisor: false,
    no_cache: true,
    ledger_sequence: REPLAY_LEDGER_SEQUENCE,
    ledger_timestamp: REPLAY_TIMESTAMP,
  };
}

// ---------- Response interpretation ----------

interface SimDiagnosticEvent {
  event_type: string;
  contract_id?: string | null;
  topics: string[];
  data: string;
  in_successful_contract_call: boolean;
}

interface SimSourceLocation {
  file: string;
  line: number;
  column?: number | null;
}

interface SimStackFrame {
  index: number;
  func_name?: string | null;
  wasm_offset?: number | null;
  source_location?: SimSourceLocation | null;
}

export interface SimResponse {
  status: string;
  error?: string | null;
  error_code?: string | null;
  events?: string[];
  diagnostic_events?: SimDiagnosticEvent[];
  logs?: string[];
  budget_usage?: {
    cpu_instructions: number;
    memory_bytes: number;
    cpu_limit: number;
    memory_limit: number;
  } | null;
  source_location?: SimSourceLocation | null;
  stack_trace?: { frames?: SimStackFrame[]; raw_message?: string } | null;
  wasm_offset?: number | null;
}

/** erst-sim prints one JSON object on stdout; tolerate stray lines around it. */
export function parseSimStdout(stdout: string): SimResponse | null {
  const lines = stdout.split('\n').map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith('{')) continue;
    try {
      const parsed = JSON.parse(lines[i]);
      if (parsed && typeof parsed.status === 'string') return parsed as SimResponse;
    } catch {
      // keep looking
    }
  }
  return null;
}

const MAX_EVENTS = 200;
const MAX_LOGS = 200;
const MAX_LOG_LEN = 2000;

function toEvent(e: SimDiagnosticEvent): EventOut {
  const kind = e.event_type === 'contract' || e.event_type === 'system' ? e.event_type : 'diagnostic';
  return {
    kind,
    contractId: e.contract_id ?? undefined,
    topics: (e.topics ?? []).slice(0, 8).map(decodeScValBase64),
    data: decodeScValBase64(e.data ?? ''),
    inSuccessfulCall: !!e.in_successful_contract_call,
  };
}

function relLocation(loc?: SimSourceLocation | null) {
  if (!loc || typeof loc.line !== 'number') return undefined;
  const file = loc.file.replace(/^.*\/src\/lib\.rs$/, 'src/lib.rs');
  return { file, line: loc.line, column: loc.column ?? undefined };
}

/** Pull the host error out of erst-sim's error string (which may be StructuredError JSON). */
export function classifyError(raw: string, errorCode?: string | null): RuntimeError {
  let message = raw;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.message === 'string') message = parsed.message;
  } catch {
    // plain string
  }
  const result: RuntimeError = { kind: 'host', message: message.slice(0, 4000) };

  if (errorCode && /timeout/i.test(errorCode)) result.kind = 'timeout';

  const m = /Error\((\w+),\s*(#?\w+)\)/.exec(message);
  if (m) {
    result.hostType = m[1];
    if (m[1] === 'Contract' && m[2].startsWith('#')) {
      result.kind = 'contract';
      result.contractCode = Number(m[2].slice(1));
    } else {
      result.hostCode = m[2];
      const kinds: Record<string, RuntimeErrorKind> = {
        Auth: 'auth',
        Budget: 'budget',
        WasmVm: 'trap',
        Storage: 'storage',
      };
      result.kind = kinds[m[1]] ?? result.kind;
    }
  } else if (/trap|unreachable/i.test(message)) {
    result.kind = 'trap';
  }
  return result;
}

export interface InterpretedRun {
  ok: boolean;
  returnValue: DecodedValue | null;
  events: EventOut[];
  diagnosticEvents: EventOut[];
  logs: string[];
  budget: Budget | null;
  error?: RuntimeError;
}

export function interpretSimResponse(resp: SimResponse, fn: string): InterpretedRun {
  const all = (resp.diagnostic_events ?? []).slice(0, MAX_EVENTS * 2).map(toEvent);
  const events = all.filter((e) => e.kind === 'contract').slice(0, MAX_EVENTS);
  const diagnosticEvents = all.filter((e) => e.kind !== 'contract').slice(0, MAX_EVENTS);

  // In debug diagnostic mode the host emits fn_return(<name>) with the return
  // value as data. That is the typed value; the Result: log line is only a
  // Rust Debug string, used as a fallback.
  let returnValue: DecodedValue | null = null;
  for (let i = diagnosticEvents.length - 1; i >= 0; i--) {
    const e = diagnosticEvents[i];
    if (e.topics[0]?.display === 'fn_return' && (e.topics.length < 2 || e.topics[1].display === fn)) {
      returnValue = e.data;
      break;
    }
  }
  const logs = (resp.logs ?? [])
    .filter((l) => !l.startsWith('Host Initialized with Budget'))
    .slice(0, MAX_LOGS)
    .map((l) => (l.length > MAX_LOG_LEN ? l.slice(0, MAX_LOG_LEN) + '…' : l));
  if (!returnValue) {
    const resultLine = logs.find((l) => l.startsWith('Result: '));
    if (resultLine) returnValue = { type: 'debug', display: resultLine.slice('Result: '.length) };
  }

  const b = resp.budget_usage;
  const budget: Budget | null = b
    ? {
        cpuInstructions: b.cpu_instructions,
        memoryBytes: b.memory_bytes,
        cpuLimit: b.cpu_limit,
        memoryLimit: b.memory_limit,
      }
    : null;

  if (resp.status === 'success') {
    return { ok: true, returnValue, events, diagnosticEvents, logs, budget };
  }

  const error = classifyError(resp.error ?? 'Simulation failed without an error message.', resp.error_code);
  error.sourceLocation = relLocation(resp.source_location);
  const frames: StackFrameOut[] = (resp.stack_trace?.frames ?? []).slice(0, 32).map((f) => ({
    index: f.index,
    function: f.func_name ?? undefined,
    wasmOffset: f.wasm_offset ?? undefined,
    location: relLocation(f.source_location),
  }));
  if (frames.length) error.stackTrace = frames;
  return { ok: false, returnValue: null, events, diagnosticEvents, logs, budget, error };
}
