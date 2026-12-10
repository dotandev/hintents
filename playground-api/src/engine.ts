// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'crypto';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import type { xdr } from '@stellar/stellar-base';
import { parseCargoOutput, scrubPaths } from './cargoDiagnostics';
import type { Config } from './config';
import { SpawnError, runProcess } from './proc';
import { buildSimRequest, interpretSimResponse, parseSimStdout, type InterpretedRun, type SimResponse } from './simulate';
import type { Diagnostic } from './types';

export type CompileOutcome =
  | { kind: 'ok'; wasm: Buffer; sha256: string; diagnostics: Diagnostic[]; durationMs: number }
  | { kind: 'error'; diagnostics: Diagnostic[]; durationMs: number }
  | { kind: 'timeout'; diagnostics: Diagnostic[]; durationMs: number }
  | { kind: 'aborted' };

export type RunOutcome =
  | { kind: 'done'; result: InterpretedRun; raw: SimResponse; durationMs: number }
  | { kind: 'timeout'; durationMs: number }
  | { kind: 'aborted' }
  | { kind: 'failed'; message: string };

/** Only what cargo and rustc need; nothing else from the server's environment reaches the build. */
function buildEnv(config: Config, slot: number): NodeJS.ProcessEnv {
  const pass = ['PATH', 'HOME', 'CARGO_HOME', 'RUSTUP_HOME', 'RUSTUP_TOOLCHAIN'];
  const env: NodeJS.ProcessEnv = {};
  for (const k of pass) if (process.env[k]) env[k] = process.env[k];
  env.CARGO_TARGET_DIR = path.join(config.slotsDir, String(slot), 'target');
  env.CARGO_NET_OFFLINE = 'true';
  env.CARGO_TERM_COLOR = 'never';
  env.CARGO_INCREMENTAL = '0';
  return env;
}

export async function compileContract(config: Config, code: string, slot: number, signal?: AbortSignal): Promise<CompileOutcome> {
  const lockFile = path.join(config.templateDir, 'Cargo.lock');
  if (!(await fs.stat(lockFile).catch(() => null))) {
    // The lock file is produced when the image warms the cargo cache; without
    // it there is no offline build to run.
    throw new SpawnError(`could not start cargo: ${lockFile} is missing (the build cache was never warmed)`);
  }
  // A fixed source directory per slot, emptied before and after every build.
  // A fixed path matters: cargo keys the user crate's artifacts on its path,
  // so a fresh temp dir per request would leave a new copy in the target
  // directory every time and slowly fill the disk.
  const workDir = path.join(config.slotsDir, String(slot), 'work');
  await fs.rm(workDir, { recursive: true, force: true });
  await fs.mkdir(workDir, { recursive: true });
  const env = buildEnv(config, slot);
  const wasmPath = path.join(env.CARGO_TARGET_DIR!, config.wasmTarget, 'release', 'playground_contract.wasm');
  try {
    await fs.mkdir(path.join(workDir, 'src'));
    await fs.copyFile(path.join(config.templateDir, 'Cargo.toml'), path.join(workDir, 'Cargo.toml'));
    await fs.copyFile(lockFile, path.join(workDir, 'Cargo.lock'));
    await fs.writeFile(path.join(workDir, 'src', 'lib.rs'), code, { mode: 0o600 });
    // Never hand back a previous request's artifact if this build fails oddly.
    await fs.rm(wasmPath, { force: true });

    const out = await runProcess(
      config.cargoBin,
      ['build', '--offline', '--locked', '--release', '--quiet', '--target', config.wasmTarget, '--message-format=json'],
      { cwd: workDir, env, timeoutMs: config.compileTimeoutMs, maxOutputBytes: config.maxBuildOutputBytes, signal },
    );
    if (out.aborted) return { kind: 'aborted' };

    const parsed = parseCargoOutput(out.stdout, workDir);
    if (out.timedOut) {
      return { kind: 'timeout', diagnostics: parsed.diagnostics, durationMs: out.durationMs };
    }
    if (out.truncated) {
      parsed.diagnostics.push({ level: 'error', code: 'output-limit', message: 'Compiler output exceeded the size limit; the build was stopped.' });
      return { kind: 'error', diagnostics: parsed.diagnostics, durationMs: out.durationMs };
    }
    if (out.code !== 0 || parsed.success === false) {
      if (!parsed.diagnostics.some((d) => d.level === 'error')) {
        // A cargo-level failure (lockfile, missing crate) rather than a rustc error.
        const text = [...parsed.other, scrubPaths(out.stderr, workDir)].join('\n').trim().slice(0, 4000);
        parsed.diagnostics.unshift({ level: 'error', code: 'cargo', message: text || `cargo exited with code ${out.code}` });
      }
      return { kind: 'error', diagnostics: parsed.diagnostics, durationMs: out.durationMs };
    }

    const stat = await fs.stat(wasmPath).catch(() => null);
    if (!stat) {
      return { kind: 'error', diagnostics: [{ level: 'error', code: 'no-artifact', message: 'The build succeeded but produced no WASM file.' }], durationMs: out.durationMs };
    }
    if (stat.size > config.maxWasmBytes) {
      return {
        kind: 'error',
        diagnostics: [{ level: 'error', code: 'wasm-too-large', message: `The compiled contract is ${stat.size} bytes; the playground limit is ${config.maxWasmBytes}.` }],
        durationMs: out.durationMs,
      };
    }
    const wasm = await fs.readFile(wasmPath);
    return {
      kind: 'ok',
      wasm,
      sha256: createHash('sha256').update(wasm).digest('hex'),
      diagnostics: parsed.diagnostics,
      durationMs: out.durationMs,
    };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function runContract(
  config: Config,
  wasm: Buffer,
  fn: string,
  args: xdr.ScVal[],
  signal?: AbortSignal,
): Promise<RunOutcome> {
  const request = buildSimRequest(wasm, fn, args);
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: os.tmpdir(),
    // erst-sim enforces its own wall clock; ours below is the backstop.
    ERST_SIM_TIMEOUT_MS: String(config.runTimeoutMs),
    RUST_LOG: 'error',
    NO_COLOR: '1',
  };
  const out = await runProcess(config.erstSimBin, [], {
    env,
    input: JSON.stringify(request),
    timeoutMs: config.runTimeoutMs + 2_000,
    maxOutputBytes: config.maxSimOutputBytes,
    signal,
  });
  if (out.aborted) return { kind: 'aborted' };
  if (out.timedOut) return { kind: 'timeout', durationMs: out.durationMs };
  if (out.truncated) return { kind: 'failed', message: 'The simulator produced more output than the playground accepts.' };

  const raw = parseSimStdout(out.stdout);
  if (!raw) {
    return { kind: 'failed', message: `erst-sim did not return a result (exit code ${out.code ?? out.signal}).` };
  }
  if (raw.error_code && /timeout/i.test(raw.error_code)) return { kind: 'timeout', durationMs: out.durationMs };
  return { kind: 'done', result: interpretSimResponse(raw, fn), raw, durationMs: out.durationMs };
}
