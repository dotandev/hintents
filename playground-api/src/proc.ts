// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import { spawn } from 'child_process';

export interface RunOptions {
  cwd?: string;
  env: NodeJS.ProcessEnv;
  input?: string;
  timeoutMs: number;
  /** Combined cap for stdout + stderr. The process is killed once exceeded. */
  maxOutputBytes: number;
  signal?: AbortSignal;
}

export interface RunOutcome {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
  aborted: boolean;
  durationMs: number;
}

export class SpawnError extends Error {
  constructor(
    message: string,
    readonly errno?: string,
  ) {
    super(message);
  }
}

/**
 * Spawns a process in its own process group, so a timeout or abort kills
 * everything it started (cargo forks rustc, erst-sim forks a worker).
 * Output past the cap is dropped and the group is killed: a contract that
 * prints forever, or a compiler error storm, cannot fill server memory.
 */
export function runProcess(command: string, args: string[], opts: RunOptions): Promise<RunOutcome> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    let child;
    try {
      child = spawn(command, args, {
        cwd: opts.cwd,
        env: opts.env,
        detached: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      reject(new SpawnError(`could not start ${command}: ${(err as Error).message}`));
      return;
    }

    const out: Buffer[] = [];
    const errOut: Buffer[] = [];
    let total = 0;
    let truncated = false;
    let timedOut = false;
    let aborted = false;
    let settled = false;

    const killGroup = () => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        try {
          child.kill('SIGKILL');
        } catch {
          // already gone
        }
      }
    };

    const collect = (sink: Buffer[]) => (chunk: Buffer) => {
      if (truncated) return;
      const room = opts.maxOutputBytes - total;
      if (chunk.length > room) {
        sink.push(chunk.subarray(0, Math.max(0, room)));
        total = opts.maxOutputBytes;
        truncated = true;
        killGroup();
        return;
      }
      sink.push(chunk);
      total += chunk.length;
    };

    child.stdout.on('data', collect(out));
    child.stderr.on('data', collect(errOut));

    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
    }, opts.timeoutMs);

    const onAbort = () => {
      aborted = true;
      killGroup();
    };
    if (opts.signal) {
      if (opts.signal.aborted) onAbort();
      else opts.signal.addEventListener('abort', onAbort, { once: true });
    }

    child.on('error', (err: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      reject(new SpawnError(`could not start ${command}: ${err.message}`, err.code));
    });

    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({
        code,
        signal,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(errOut).toString('utf8'),
        timedOut,
        truncated,
        aborted,
        durationMs: Date.now() - started,
      });
    });

    child.stdin.on('error', () => {
      // The child may exit before reading all of stdin; that surfaces via close.
    });
    if (opts.input !== undefined) child.stdin.end(opts.input);
    else child.stdin.end();
  });
}
