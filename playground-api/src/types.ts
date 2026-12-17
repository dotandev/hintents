// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// Wire types for the playground API. erst-playground keeps a copy of these
// in src/lib/api.ts; change both together.

export type DiagnosticLevel = 'error' | 'warning' | 'note' | 'help';

/** A compiler or source-policy message, positioned in src/lib.rs (1-based). */
export interface Diagnostic {
  level: DiagnosticLevel;
  message: string;
  /** rustc error code such as E0425, or a policy code such as forbidden-macro. */
  code?: string;
  line?: number;
  column?: number;
  endLine?: number;
  endColumn?: number;
  /** Extra help/note lines rustc attached to the message. */
  notes?: string[];
  /** The full human-readable message as cargo rendered it. */
  rendered?: string;
}

export type ArgType =
  | 'bool'
  | 'void'
  | 'u32'
  | 'i32'
  | 'u64'
  | 'i64'
  | 'u128'
  | 'i128'
  | 'u256'
  | 'i256'
  | 'symbol'
  | 'string'
  | 'bytes'
  | 'address'
  | 'vec'
  | 'map';

/**
 * A typed contract argument. `value` is:
 * - bool: true | false
 * - void: omitted / null
 * - integers: a decimal string (or a safe JS integer)
 * - symbol / string: a string
 * - bytes: a hex string, optional 0x prefix
 * - address: a G... account or C... contract strkey
 * - vec: an array of TypedArg
 * - map: an array of [TypedArg, TypedArg] pairs
 *
 * The short string form "type:value" is also accepted for scalars,
 * e.g. "u32:7", "symbol:world", "address:GABC...".
 */
export interface TypedArg {
  type: ArgType;
  value?: unknown;
}

export interface DecodedValue {
  type: string;
  display: string;
}

export interface EventOut {
  kind: 'contract' | 'system' | 'diagnostic';
  contractId?: string;
  topics: DecodedValue[];
  data: DecodedValue;
  inSuccessfulCall: boolean;
}

export interface Budget {
  cpuInstructions: number;
  memoryBytes: number;
  cpuLimit: number;
  memoryLimit: number;
}

export interface SourceLocation {
  file: string;
  line: number;
  column?: number;
}

export interface StackFrameOut {
  index: number;
  function?: string;
  wasmOffset?: number;
  location?: SourceLocation;
}

export type RuntimeErrorKind = 'contract' | 'auth' | 'budget' | 'trap' | 'storage' | 'host' | 'timeout';

export interface RuntimeError {
  kind: RuntimeErrorKind;
  message: string;
  /** The u32 code from Error(Contract, #N); map it with the source's #[contracterror] enum. */
  contractCode?: number;
  /** Host error type and code, e.g. "Auth" and "InvalidAction". */
  hostType?: string;
  hostCode?: string;
  sourceLocation?: SourceLocation;
  stackTrace?: StackFrameOut[];
}

export interface Timings {
  queueMs: number;
  compileMs: number;
  runMs?: number;
}

export type RunResponse =
  | { status: 'rejected'; diagnostics: Diagnostic[] }
  | { status: 'compile_error'; diagnostics: Diagnostic[]; timings: Timings }
  | { status: 'timeout'; phase: 'compile' | 'run'; limitMs: number; diagnostics: Diagnostic[]; timings: Timings }
  | {
      status: 'success';
      function: string;
      diagnostics: Diagnostic[];
      returnValue: DecodedValue | null;
      events: EventOut[];
      diagnosticEvents: EventOut[];
      logs: string[];
      budget: Budget | null;
      wasm: { size: number; sha256: string };
      timings: Timings;
      raw: unknown;
    }
  | {
      status: 'runtime_error';
      function: string;
      diagnostics: Diagnostic[];
      error: RuntimeError;
      events: EventOut[];
      diagnosticEvents: EventOut[];
      logs: string[];
      budget: Budget | null;
      wasm: { size: number; sha256: string };
      timings: Timings;
      raw: unknown;
    };

export interface ErrorBody {
  status: 'invalid_request' | 'busy' | 'rate_limited' | 'unavailable' | 'internal';
  message: string;
  retryAfterSeconds?: number;
}
