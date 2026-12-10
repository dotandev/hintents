// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import type { Diagnostic } from './types';

// The playground compiles untrusted Rust on the server. Compiling is not
// running, but rustc will happily read files and environment variables at
// compile time on the code's behalf, and the error messages it prints would
// carry what it read back to the caller. This scan rejects the constructs
// that do that before cargo ever sees the code.
//
// It works on a copy of the source with comments and string/char literals
// blanked out (same length, newlines kept), so positions stay exact and a
// word inside a string or comment never trips it.

export const MAX_SOURCE_BYTES = 64 * 1024;
export const MAX_SOURCE_LINES = 3000;

interface Rule {
  code: string;
  reason: string;
}

/** Identifiers rejected wherever they appear as code (including r#raw forms and `use ... as` aliases). */
const FORBIDDEN_IDENTS: Record<string, Rule> = {
  include: { code: 'forbidden-macro', reason: 'include! reads a file on the build server at compile time.' },
  include_str: { code: 'forbidden-macro', reason: 'include_str! reads a file on the build server at compile time.' },
  include_bytes: { code: 'forbidden-macro', reason: 'include_bytes! reads a file on the build server at compile time.' },
  option_env: { code: 'forbidden-macro', reason: 'option_env! reads the build server\'s environment at compile time.' },
  contractimport: {
    code: 'forbidden-macro',
    reason: 'contractimport! loads a WASM file from the build server; the playground builds a single contract.',
  },
  contractfile: { code: 'forbidden-macro', reason: 'contractfile! reads a file on the build server at compile time.' },
  debugger_visualizer: {
    code: 'forbidden-attribute',
    reason: '#[debugger_visualizer] embeds a file from the build server.',
  },
  asm: { code: 'forbidden-macro', reason: 'Inline assembly is not available to Soroban contracts.' },
  global_asm: {
    code: 'forbidden-macro',
    reason: 'global_asm! can embed files from the build server (.incbin) and is not available to Soroban contracts.',
  },
  naked_asm: { code: 'forbidden-macro', reason: 'Inline assembly is not available to Soroban contracts.' },
  paste: {
    code: 'forbidden-crate',
    reason: 'paste can assemble forbidden macro names from pieces; it is not needed for a single contract.',
  },
};

export interface ScanResult {
  ok: boolean;
  diagnostics: Diagnostic[];
}

/** Blank out comments and string/char literals, keeping length and newlines. */
export function maskSource(src: string): string {
  // Char codes in a typed array: same length and newlines, numeric writes only.
  const out = new Uint16Array(src.length);
  for (let k = 0; k < src.length; k++) out[k] = src.charCodeAt(k);
  const n = src.length;
  const blank = (from: number, to: number) => {
    for (let k = from; k < to && k < n; k++) if (out[k] !== 10) out[k] = 32;
  };
  const isIdentChar = (c: string | undefined) => !!c && /[A-Za-z0-9_]/.test(c);

  let i = 0;
  while (i < n) {
    const c = src[i];
    const next = src[i + 1];

    // Line comment
    if (c === '/' && next === '/') {
      const end = src.indexOf('\n', i);
      const stop = end === -1 ? n : end;
      blank(i, stop);
      i = stop;
      continue;
    }
    // Block comment (nests in Rust)
    if (c === '/' && next === '*') {
      let depth = 1;
      let j = i + 2;
      while (j < n && depth > 0) {
        if (src[j] === '/' && src[j + 1] === '*') {
          depth++;
          j += 2;
        } else if (src[j] === '*' && src[j + 1] === '/') {
          depth--;
          j += 2;
        } else j++;
      }
      blank(i, j);
      i = j;
      continue;
    }

    // Raw strings: r"..", r#".."#, br#".."#, cr#".."#
    const rawMatch = /^(?:b|c)?r(#*)"/.exec(src.slice(i, i + 260));
    if (rawMatch && !isIdentChar(src[i - 1])) {
      const hashes = rawMatch[1];
      const close = '"' + hashes;
      const bodyStart = i + rawMatch[0].length;
      const end = src.indexOf(close, bodyStart);
      const stop = end === -1 ? n : end + close.length;
      blank(i, stop);
      i = stop;
      continue;
    }

    // Normal strings, including b".." and c".."
    if (c === '"' || ((c === 'b' || c === 'c') && next === '"' && !isIdentChar(src[i - 1]))) {
      let j = c === '"' ? i + 1 : i + 2;
      while (j < n && src[j] !== '"') {
        if (src[j] === '\\') j += 2;
        else j++;
      }
      const stop = Math.min(n, j + 1);
      blank(i, stop);
      i = stop;
      continue;
    }

    // Char / byte literals versus lifetimes
    if (c === "'" || (c === 'b' && next === "'" && !isIdentChar(src[i - 1]))) {
      const q = c === "'" ? i : i + 1;
      if (src[q + 1] === '\\') {
        let j = q + 2;
        while (j < n && src[j] !== "'" && src[j] !== '\n') j++;
        const stop = Math.min(n, j + 1);
        blank(i, stop);
        i = stop;
        continue;
      }
      const cp = src.codePointAt(q + 1);
      const width = cp !== undefined && cp > 0xffff ? 2 : 1;
      if (cp !== undefined && src[q + 1 + width] === "'") {
        const stop = q + 2 + width;
        blank(i, stop);
        i = stop;
        continue;
      }
      // A lifetime such as 'a: leave it.
      i = q + 1;
      continue;
    }

    i++;
  }
  return fromCodes(out);
}

function positionOf(src: string, index: number): { line: number; column: number } {
  let line = 1;
  let lastNewline = -1;
  for (let k = 0; k < index; k++) {
    if (src.charCodeAt(k) === 10) {
      line++;
      lastNewline = k;
    }
  }
  return { line, column: index - lastNewline };
}

function diag(src: string, start: number, length: number, rule: Rule, what: string): Diagnostic {
  const a = positionOf(src, start);
  const b = positionOf(src, start + length);
  return {
    level: 'error',
    code: rule.code,
    message: `${what} is not allowed in the playground. ${rule.reason}`,
    line: a.line,
    column: a.column,
    endLine: b.line,
    endColumn: b.column,
  };
}

/** Finds the bracketed body of each attribute (#[...] or #![...]) in masked source. */
function attributeSpans(masked: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  // One way to match each input: `#`, spaces, an optional `!` and its spaces, `[`.
  const re = /#\s*(?:!\s*)?\[/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(masked))) {
    let depth = 1;
    let j = m.index + m[0].length;
    while (j < masked.length && depth > 0) {
      if (masked[j] === '[') depth++;
      else if (masked[j] === ']') depth--;
      j++;
    }
    spans.push([m.index, j]);
  }
  return spans;
}

/**
 * Check user source against the compile-time access policy. Returns every
 * violation (not just the first) so the editor can underline all of them.
 */
export function scanSource(src: string): ScanResult {
  const diagnostics: Diagnostic[] = [];

  if (Buffer.byteLength(src, 'utf8') > MAX_SOURCE_BYTES) {
    return {
      ok: false,
      diagnostics: [
        {
          level: 'error',
          code: 'source-too-large',
          message: `Source is larger than ${MAX_SOURCE_BYTES / 1024} KiB.`,
        },
      ],
    };
  }
  if (src.split('\n').length > MAX_SOURCE_LINES) {
    return {
      ok: false,
      diagnostics: [
        { level: 'error', code: 'source-too-large', message: `Source has more than ${MAX_SOURCE_LINES} lines.` },
      ],
    };
  }
  if (src.includes('\u0000')) {
    return { ok: false, diagnostics: [{ level: 'error', code: 'invalid-source', message: 'Source contains a NUL byte.' }] };
  }

  const masked = maskSource(src);

  // 1. Forbidden identifiers, anywhere in code (macros, paths, use-aliases).
  const identRe = /(?<![A-Za-z0-9_])(r#)?([A-Za-z_][A-Za-z0-9_]*)/g;
  let m: RegExpExecArray | null;
  while ((m = identRe.exec(masked))) {
    const name = m[2];
    const rule = FORBIDDEN_IDENTS[name];
    if (rule) {
      diagnostics.push(diag(src, m.index, m[0].length, rule, `\`${name}\``));
      continue;
    }
    if (name === 'env') {
      // `env` is the usual name of the Env parameter, so only the macro
      // (env!) and paths that name the macro (core::env, use std::env as x)
      // are rejected.
      const after = masked.slice(m.index + m[0].length);
      const before = masked.slice(0, m.index);
      const isMacro = /^\s*!/.test(after) && !/^\s*!=/.test(after);
      const isPathToMacro = /::\s*$/.test(before) && !/^\s*::/.test(after);
      if (isMacro || isPathToMacro) {
        diagnostics.push(
          diag(src, m.index, m[0].length, {
            code: 'forbidden-macro',
            reason: 'env! reads the build server\'s environment at compile time.',
          }, '`env!`'),
        );
      }
    }
  }

  // 2. Out-of-line modules: `mod name;` loads another file from disk.
  const modRe = /(?<![A-Za-z0-9_])mod\s+(?:r#)?[A-Za-z_][A-Za-z0-9_]*\s*;/g;
  while ((m = modRe.exec(masked))) {
    diagnostics.push(
      diag(src, m.index, m[0].length, {
        code: 'forbidden-module',
        reason: 'A module declared with `mod name;` is loaded from a file. Write it inline: `mod name { ... }`.',
      }, '`mod name;`'),
    );
  }

  // 3. extern crate: the playground has exactly one dependency.
  const externRe = /(?<![A-Za-z0-9_])extern\s+crate\b/g;
  while ((m = externRe.exec(masked))) {
    diagnostics.push(
      diag(src, m.index, m[0].length, {
        code: 'forbidden-crate',
        reason: 'Use soroban_sdk (already a dependency) through `use soroban_sdk::...`.',
      }, '`extern crate`'),
    );
  }

  // 4. Attributes that point the compiler or linker at files.
  for (const [start, end] of attributeSpans(masked)) {
    const body = masked.slice(start, end);
    const pathAttr = /(?<![A-Za-z0-9_])path\s*=/.exec(body);
    if (pathAttr) {
      diagnostics.push(
        diag(src, start + pathAttr.index, pathAttr[0].length, {
          code: 'forbidden-attribute',
          reason: '#[path = "..."] loads a module from an arbitrary file on the build server.',
        }, '`#[path]`'),
      );
    }
    const linkAttr = /(?<![A-Za-z0-9_])link(?:_args)?\s*\(/.exec(body);
    if (linkAttr) {
      diagnostics.push(
        diag(src, start + linkAttr.index, linkAttr[0].length, {
          code: 'forbidden-attribute',
          reason: '#[link(...)] can make the linker read files from the build server.',
        }, '`#[link]`'),
      );
    }
  }

  diagnostics.sort((a, b) => (a.line ?? 0) - (b.line ?? 0) || (a.column ?? 0) - (b.column ?? 0));
  return { ok: diagnostics.length === 0, diagnostics };
}

/** Builds a string from char codes in chunks (spreading a large array overflows the stack). */
function fromCodes(codes: Uint16Array): string {
  let s = '';
  for (let i = 0; i < codes.length; i += 8192) s += String.fromCharCode(...codes.subarray(i, i + 8192));
  return s;
}
