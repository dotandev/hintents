// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import type { Diagnostic, DiagnosticLevel } from './types';

interface CargoSpan {
  file_name: string;
  line_start: number;
  line_end: number;
  column_start: number;
  column_end: number;
  is_primary: boolean;
  label?: string | null;
  expansion?: { span: CargoSpan } | null;
}

interface CargoMessage {
  message: string;
  level: string;
  code?: { code: string } | null;
  spans: CargoSpan[];
  children?: CargoMessage[];
  rendered?: string | null;
}

export interface ParsedBuild {
  diagnostics: Diagnostic[];
  /** From the final build-finished record; undefined if cargo never got there. */
  success?: boolean;
  /** Non-JSON lines (cargo's own errors, e.g. a lockfile problem). */
  other: string[];
}

const MAX_DIAGNOSTICS = 100;
const MAX_TEXT = 4000;

// cargo hands rustc the workspace crate's path relative to the package, so
// the user's file is exactly "src/lib.rs". Dependencies also have a
// src/lib.rs, but always under an absolute registry path.
function isUserFile(file: string, workDir?: string): boolean {
  return file === 'src/lib.rs' || (!!workDir && file === `${workDir}/src/lib.rs`);
}

/**
 * The span that points into the user's file. rustc reports errors produced
 * inside a macro at the macro's definition, with an `expansion` chain that
 * leads back to the call site; walk it until it lands in src/lib.rs.
 */
function userSpan(spans: CargoSpan[], workDir?: string): CargoSpan | undefined {
  const ordered = [...spans.filter((s) => s.is_primary), ...spans.filter((s) => !s.is_primary)];
  for (const start of ordered) {
    let span: CargoSpan | undefined = start;
    for (let depth = 0; span && depth < 16; depth++) {
      if (isUserFile(span.file_name, workDir)) return span;
      span = span.expansion?.span;
    }
  }
  return undefined;
}

function normalizeLevel(level: string): DiagnosticLevel | null {
  if (level === 'error' || level.startsWith('error')) return 'error';
  if (level === 'warning') return 'warning';
  if (level === 'note') return 'note';
  if (level === 'help') return 'help';
  return null;
}

/** Remove server paths (temp dir, cargo registry, toolchain) from compiler text. */
export function scrubPaths(text: string, workDir?: string): string {
  let out = text;
  if (workDir) out = out.split(workDir + '/').join('').split(workDir).join('.');
  return out
    .replace(/\/[^\s'"`]*\/registry\/src\/[^/\s]+\//g, '<registry>/')
    .replace(/\/[^\s'"`]*\/rustlib\/src\/rust\//g, '<rust>/')
    .replace(/\/(?:tmp|var|opt|home|root|usr)\/[^\s'"`:)]*/g, '<path>');
}

function clip(text: string): string {
  return text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) + '\n[truncated]' : text;
}

const NOISE = [/^aborting due to/, /^could not compile/, /^\d+ warnings? emitted/, /^For more information about/];

/**
 * Parse `cargo build --message-format=json` output into editor-ready
 * diagnostics. Lines that are not JSON are kept in `other`.
 */
export function parseCargoOutput(stdout: string, workDir?: string): ParsedBuild {
  const diagnostics: Diagnostic[] = [];
  const other: string[] = [];
  let success: boolean | undefined;
  const seen = new Set<string>();

  for (const line of stdout.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let record: { reason?: string; message?: CargoMessage; success?: boolean };
    try {
      record = JSON.parse(trimmed);
    } catch {
      other.push(scrubPaths(trimmed, workDir));
      continue;
    }
    if (record.reason === 'build-finished') {
      success = record.success === true;
      continue;
    }
    if (record.reason !== 'compiler-message' || !record.message) continue;

    const msg = record.message;
    const level = normalizeLevel(msg.level);
    if (!level) continue;
    if (msg.spans.length === 0 && NOISE.some((re) => re.test(msg.message))) continue;

    const span = userSpan(msg.spans ?? [], workDir);
    const notes = (msg.children ?? [])
      .filter((c) => c.message)
      .map((c) => {
        const childSpan = userSpan(c.spans ?? [], workDir);
        const where = childSpan ? ` (line ${childSpan.line_start})` : '';
        return clip(scrubPaths(`${c.level}: ${c.message}${where}`, workDir));
      });

    const d: Diagnostic = {
      level,
      message: clip(scrubPaths(msg.message, workDir)),
    };
    if (msg.code?.code) d.code = msg.code.code;
    if (span) {
      d.line = span.line_start;
      d.column = span.column_start;
      d.endLine = span.line_end;
      d.endColumn = span.column_end;
    }
    if (notes.length) d.notes = notes;
    if (msg.rendered) d.rendered = clip(scrubPaths(msg.rendered, workDir));

    const key = `${d.level}|${d.message}|${d.line}|${d.column}`;
    if (seen.has(key)) continue;
    seen.add(key);
    diagnostics.push(d);
    if (diagnostics.length >= MAX_DIAGNOSTICS) break;
  }

  diagnostics.sort((a, b) => {
    const rank = (l: DiagnosticLevel) => (l === 'error' ? 0 : l === 'warning' ? 1 : 2);
    return rank(a.level) - rank(b.level) || (a.line ?? 1e9) - (b.line ?? 1e9);
  });
  return { diagnostics, success, other };
}
