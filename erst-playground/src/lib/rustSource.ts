// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// Lightweight reading of the contract source in the browser: which public
// functions it exports (for the function picker and argument fields) and
// which #[contracterror] codes it defines (to name a contract error and
// point at its line). This is a lexical scan, not a Rust parser.

export interface ContractParam {
  name: string;
  type: string;
}

export interface ContractFn {
  name: string;
  params: ContractParam[];
  returns?: string;
  line: number;
}

export interface ContractErrorVariant {
  enumName: string;
  variant: string;
  code: number;
  line: number;
}

/** Blank comments and string contents, keeping offsets and newlines. */
export function maskComments(src: string): string {
  // Char codes in a typed array: same length and newlines, numeric writes only.
  const out = new Uint16Array(src.length);
  for (let k = 0; k < src.length; k++) out[k] = src.charCodeAt(k);
  const n = src.length;
  const blank = (a: number, b: number) => {
    for (let k = a; k < b && k < n; k++) if (out[k] !== 10) out[k] = 32;
  };
  let i = 0;
  while (i < n) {
    const c = src[i];
    const next = src[i + 1];
    if (c === '/' && next === '/') {
      const end = src.indexOf('\n', i);
      const stop = end === -1 ? n : end;
      blank(i, stop);
      i = stop;
    } else if (c === '/' && next === '*') {
      let depth = 1;
      let j = i + 2;
      while (j < n && depth > 0) {
        if (src[j] === '/' && src[j + 1] === '*') { depth++; j += 2; }
        else if (src[j] === '*' && src[j + 1] === '/') { depth--; j += 2; }
        else j++;
      }
      blank(i, j);
      i = j;
    } else if (c === '"') {
      let j = i + 1;
      while (j < n && src[j] !== '"') j += src[j] === '\\' ? 2 : 1;
      blank(i + 1, j);
      i = j + 1;
    } else i++;
  }
  return fromCodes(out);
}

function lineAt(src: string, index: number): number {
  let line = 1;
  for (let k = 0; k < index; k++) if (src.charCodeAt(k) === 10) line++;
  return line;
}

function splitTopLevel(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of list) {
    if (ch === '<' || ch === '(' || ch === '[') depth++;
    if (ch === '>' || ch === ')' || ch === ']') depth--;
    if (ch === ',' && depth === 0) {
      parts.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts.map((p) => p.trim()).filter(Boolean);
}

/** Index of the matching closing brace for the brace at `open`. */
function matchBrace(text: string, open: number): number {
  let depth = 0;
  for (let k = open; k < text.length; k++) {
    if (text[k] === '{') depth++;
    else if (text[k] === '}' && --depth === 0) return k;
  }
  return text.length;
}

/**
 * Public functions of #[contractimpl] blocks. Falls back to every `pub fn`
 * in the file when no #[contractimpl] block is found.
 */
export function parseContractFns(src: string): ContractFn[] {
  const masked = maskComments(src);
  const regions: Array<[number, number]> = [];
  const implRe = /#\s*\[\s*contractimpl[^\]]*\]\s*impl\b[^{]*\{/g;
  let m: RegExpExecArray | null;
  while ((m = implRe.exec(masked))) {
    const open = m.index + m[0].length - 1;
    regions.push([open, matchBrace(masked, open)]);
  }
  if (regions.length === 0) regions.push([0, masked.length]);

  const fns: ContractFn[] = [];
  const seen = new Set<string>();
  for (const [from, to] of regions) {
    const body = masked.slice(from, to);
    const fnRe = /\bpub\s+fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)\s*(?:->\s*([^{;]+?))?\s*[{;]/g;
    while ((m = fnRe.exec(body))) {
      const name = m[1];
      if (name.startsWith('__') || seen.has(name)) continue;
      seen.add(name);
      const params = splitTopLevel(m[2])
        .map((p) => {
          const idx = p.indexOf(':');
          if (idx < 0) return null;
          return { name: p.slice(0, idx).replace(/\bmut\b/, '').trim(), type: p.slice(idx + 1).trim().replace(/\s+/g, ' ') };
        })
        .filter((p): p is ContractParam => !!p && !/^&?\s*(soroban_sdk::)?Env$/.test(p.type));
      fns.push({ name, params, returns: m[3]?.trim().replace(/\s+/g, ' '), line: lineAt(src, from + m.index) });
    }
  }
  return fns;
}

/** Variants of every #[contracterror] enum, with their codes and lines. */
export function parseContractErrors(src: string): ContractErrorVariant[] {
  const masked = maskComments(src);
  const out: ContractErrorVariant[] = [];
  const re = /#\s*\[\s*contracterror\s*\]([\s\S]*?)\benum\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(masked))) {
    // Only attributes may sit between #[contracterror] and the enum.
    if (/[;{}]/.test(m[1].replace(/#\s*!?\s*\[[^\]]*\]/g, ''))) continue;
    const open = m.index + m[0].length - 1;
    const close = matchBrace(masked, open);
    const body = masked.slice(open + 1, close);
    const variantRe = /([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(\d+)/g;
    let v: RegExpExecArray | null;
    while ((v = variantRe.exec(body))) {
      out.push({ enumName: m[2], variant: v[1], code: Number(v[2]), line: lineAt(src, open + 1 + v.index) });
    }
  }
  return out;
}

/** Builds a string from char codes in chunks (spreading a large array overflows the stack). */
function fromCodes(codes: Uint16Array): string {
  let s = '';
  for (let i = 0; i < codes.length; i += 8192) s += String.fromCharCode(...codes.subarray(i, i + 8192));
  return s;
}
