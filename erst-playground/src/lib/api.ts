// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// Client for playground-api. The types mirror playground-api/src/types.ts;
// change both together.

export type DiagnosticLevel = 'error' | 'warning' | 'note' | 'help';

export interface Diagnostic {
  level: DiagnosticLevel;
  message: string;
  code?: string;
  line?: number;
  column?: number;
  endLine?: number;
  endColumn?: number;
  notes?: string[];
  rendered?: string;
}

export type ArgType =
  | 'bool' | 'void' | 'u32' | 'i32' | 'u64' | 'i64' | 'u128' | 'i128' | 'u256' | 'i256'
  | 'symbol' | 'string' | 'bytes' | 'address' | 'vec' | 'map';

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
  contractCode?: number;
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

interface RunCommon {
  function: string;
  diagnostics: Diagnostic[];
  events: EventOut[];
  diagnosticEvents: EventOut[];
  logs: string[];
  budget: Budget | null;
  wasm: { size: number; sha256: string };
  timings: Timings;
  raw: unknown;
}

export type RunResponse =
  | { status: 'rejected'; diagnostics: Diagnostic[] }
  | { status: 'compile_error'; diagnostics: Diagnostic[]; timings: Timings }
  | { status: 'timeout'; phase: 'compile' | 'run'; limitMs: number; diagnostics: Diagnostic[]; timings: Timings }
  | ({ status: 'success'; returnValue: DecodedValue | null } & RunCommon)
  | ({ status: 'runtime_error'; error: RuntimeError } & RunCommon);

export interface ErrorBody {
  status: 'invalid_request' | 'busy' | 'rate_limited' | 'unavailable' | 'internal';
  message: string;
  retryAfterSeconds?: number;
}

export type RunPhase = 'compiling' | 'running';

/** Base URL of playground-api, without a trailing slash. */
export function apiBase(): string {
  const explicit = process.env.NEXT_PUBLIC_PLAYGROUND_API_URL;
  if (explicit) return explicit.replace(/\/+$/, '');
  // Older deployments set the full compile endpoint.
  const legacy = process.env.NEXT_PUBLIC_COMPILER_URL;
  if (legacy) return legacy.replace(/\/api\/compile\/?$/, '').replace(/\/+$/, '');
  return 'http://localhost:8080';
}

export class ApiUnreachableError extends Error {}

export interface HealthInfo {
  ok: boolean;
  sdk: string;
  target: string;
  limits?: { compileTimeoutMs: number; runTimeoutMs: number; rateLimitPerMinute: number };
}

export async function fetchHealth(signal?: AbortSignal): Promise<HealthInfo> {
  let res: Response;
  try {
    res = await fetch(`${apiBase()}/api/health`, { signal, cache: 'no-store' });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new ApiUnreachableError('unreachable');
  }
  if (!res.ok) throw new ApiUnreachableError(`health returned ${res.status}`);
  return res.json();
}

export interface RunRequest {
  code: string;
  function: string;
  args: TypedArg[];
}

export type RunResult = { kind: 'run'; body: RunResponse } | { kind: 'error'; http: number; body: ErrorBody };

/**
 * POST /api/run?stream=1. Calls onPhase as the server reports progress,
 * then resolves with the final body. Throws ApiUnreachableError when the
 * request never reaches the server.
 */
export async function runContract(
  req: RunRequest,
  onPhase: (phase: RunPhase) => void,
  signal?: AbortSignal,
): Promise<RunResult> {
  let res: Response;
  try {
    res = await fetch(`${apiBase()}/api/run?stream=1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
      signal,
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new ApiUnreachableError('unreachable');
  }

  const contentType = res.headers.get('content-type') ?? '';
  if (!contentType.includes('ndjson')) {
    const body = await res.json().catch(() => null);
    if (!body || typeof body.status !== 'string') {
      return { kind: 'error', http: res.status, body: { status: 'internal', message: `The API answered ${res.status} without a result.` } };
    }
    return toResult(res.status, body);
  }

  const reader = res.body?.getReader();
  if (!reader) throw new ApiUnreachableError('no body');
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buffer += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.phase) onPhase(msg.phase as RunPhase);
      if (msg.result) return toResult(msg.httpStatus ?? 200, msg.result);
    }
    if (done) break;
  }
  return { kind: 'error', http: 502, body: { status: 'internal', message: 'The connection closed before a result arrived.' } };
}

function toResult(http: number, body: { status: string }): RunResult {
  const runStatuses = ['rejected', 'compile_error', 'timeout', 'success', 'runtime_error'];
  if (runStatuses.includes(body.status)) return { kind: 'run', body: body as RunResponse };
  return { kind: 'error', http, body: body as ErrorBody };
}
