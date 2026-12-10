// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { maskSource, scanSource } from '../sourcePolicy';

const CLEAN = `#![no_std]
use soroban_sdk::{contract, contractimpl, log, Env, Symbol};

#[contract]
pub struct C;

#[contractimpl]
impl C {
    /// Says include_str!("x") in a doc comment, which is fine.
    pub fn hello(env: Env, to: Symbol) -> Symbol {
        let path = 3; // a local called path is fine
        let s = "include_bytes!(\\"/etc/passwd\\") inside a string";
        let r = r#"env!("HOME")"#;
        let c = '"';
        let _ = (path, s, r, c);
        log!(&env, "hi {}", to);
        mod inner { pub fn f() {} }
        if env.ledger().sequence() != 0 { }
        to
    }
}
`;

function codes(src: string) {
  return scanSource(src).diagnostics.map((d) => `${d.code}@${d.line}:${d.column}`);
}

test('accepts ordinary contract code, including the words in comments and strings', () => {
  const r = scanSource(CLEAN);
  assert.deepEqual(r.diagnostics, []);
  assert.equal(r.ok, true);
});

test('masking keeps length and line structure', () => {
  const masked = maskSource(CLEAN);
  assert.equal(masked.length, CLEAN.length);
  assert.equal(masked.split('\n').length, CLEAN.split('\n').length);
  assert.ok(!masked.includes('include_bytes'));
});

test('rejects file and environment macros, with positions', () => {
  const src = 'const A: &str = include_str!("/etc/passwd");\nconst B: &[u8] = include_bytes ! ("k");\nconst C: &str = env!("HOME");\n';
  assert.deepEqual(codes(src), ['forbidden-macro@1:17', 'forbidden-macro@2:18', 'forbidden-macro@3:17']);
});

test('rejects path-qualified, raw and aliased forms', () => {
  assert.equal(scanSource('const A: &str = core::include_str!("x");').ok, false);
  assert.equal(scanSource('const A: &str = r#include_str!("x");').ok, false);
  assert.equal(scanSource('use core::include_bytes as grab;').ok, false);
  assert.equal(scanSource('use core::env as e;').ok, false);
  assert.equal(scanSource('const A: Option<&str> = option_env!("X");').ok, false);
  assert.equal(scanSource('include!("other.rs");').ok, false);
});

test('allows env as a parameter, field and method receiver', () => {
  assert.equal(scanSource('fn f(env: Env) { env.storage(); let e = &env; if env != env {} }').ok, true);
});

test('rejects out-of-line modules and #[path]', () => {
  assert.deepEqual(codes('mod secrets;\n'), ['forbidden-module@1:1']);
  assert.equal(scanSource('#[path = "/etc/passwd"]\nmod x { }').ok, false);
  assert.equal(scanSource('#[cfg_attr(all(), path = "/etc/hosts")]\nmod x { }').ok, false);
  assert.equal(scanSource('mod inline { pub fn f() {} }').ok, true);
});

test('rejects soroban file-loading macros, link attributes, asm and extern crate', () => {
  assert.equal(scanSource('soroban_sdk::contractimport!(file = "/x.wasm");').ok, false);
  assert.equal(scanSource('#[link(name = "x", kind = "static")]\nextern "C" {}').ok, false);
  assert.equal(scanSource('core::arch::global_asm!(".incbin \\"/etc/passwd\\"");').ok, false);
  assert.equal(scanSource('extern crate alloc;').ok, false);
  assert.equal(scanSource('#![debugger_visualizer(gdb_script_file = "x.py")]').ok, false);
});

test('handles lifetimes, chars and nested comments without losing track', () => {
  const src = "fn f<'a>(x: &'a str) -> char { /* outer /* inner include_str!() */ still */ 'x' }\nconst Z: &str = include_str!(\"y\");";
  assert.deepEqual(codes(src), ['forbidden-macro@2:17']);
});

test('rejects oversized source and NUL bytes', () => {
  assert.equal(scanSource('a'.repeat(70 * 1024)).diagnostics[0].code, 'source-too-large');
  assert.equal(scanSource('fn f() {}\u0000').diagnostics[0].code, 'invalid-source');
});

test('a long run of spaces after # is checked in linear time (no regex backtracking)', () => {
  const hostile = '#' + ' '.repeat(60_000) + 'x';
  const started = Date.now();
  scanSource(`#![no_std]\n${hostile}\n`);
  assert.ok(Date.now() - started < 500, 'source policy took too long on a hostile input');
});
