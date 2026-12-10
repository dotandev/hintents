// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import path from 'path';

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export interface Config {
  port: number;
  allowedOrigins: string[];
  /** Directory holding Cargo.toml, Cargo.lock and the warm-up src/lib.rs. */
  templateDir: string;
  /** Holds one warmed cargo target directory per slot: <slotsDir>/<n>/target. */
  slotsDir: string;
  cargoBin: string;
  erstSimBin: string;
  wasmTarget: string;
  buildSlots: number;
  maxQueue: number;
  queueWaitMs: number;
  compileTimeoutMs: number;
  runTimeoutMs: number;
  maxBuildOutputBytes: number;
  maxSimOutputBytes: number;
  maxWasmBytes: number;
  rateLimitPerMinute: number;
  /** Value for Express "trust proxy"; set when running behind a load balancer. */
  trustProxy: string | number | boolean;
  sdkVersion: string;
}

export function loadConfig(): Config {
  const root = path.resolve(__dirname, '..');
  const trust = process.env.TRUST_PROXY;
  return {
    port: int('PORT', 8080),
    allowedOrigins: (process.env.ALLOWED_ORIGINS ??
      'https://playground.erstt.xyz,http://localhost:3002,http://127.0.0.1:3002')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    templateDir: process.env.TEMPLATE_DIR ?? path.join(root, 'template'),
    slotsDir: process.env.SLOTS_DIR ?? path.join(root, '.slots'),
    cargoBin: process.env.CARGO_BIN ?? 'cargo',
    erstSimBin: process.env.ERST_SIM_BIN ?? 'erst-sim',
    wasmTarget: process.env.WASM_TARGET ?? 'wasm32v1-none',
    buildSlots: int('BUILD_SLOTS', 2),
    maxQueue: int('MAX_QUEUE', 6),
    queueWaitMs: int('QUEUE_WAIT_MS', 30_000),
    compileTimeoutMs: int('COMPILE_TIMEOUT_MS', 60_000),
    runTimeoutMs: int('RUN_TIMEOUT_MS', 10_000),
    maxBuildOutputBytes: int('MAX_BUILD_OUTPUT_BYTES', 4 * 1024 * 1024),
    maxSimOutputBytes: int('MAX_SIM_OUTPUT_BYTES', 8 * 1024 * 1024),
    maxWasmBytes: int('MAX_WASM_BYTES', 2 * 1024 * 1024),
    rateLimitPerMinute: int('RATE_LIMIT_PER_MINUTE', 12),
    trustProxy: trust === undefined ? false : /^\d+$/.test(trust) ? Number(trust) : trust === 'true' ? true : trust,
    sdkVersion: '27.0.6',
  };
}
