// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCargoOutput, scrubPaths } from '../cargoDiagnostics';

const WORK = '/tmp/erst-pg-AbC123';

const lines = [
  JSON.stringify({ reason: 'compiler-artifact', package_id: 'soroban-sdk 27.0.6', target: { name: 'soroban_sdk' } }),
  JSON.stringify({
    reason: 'compiler-message',
    message: {
      message: 'cannot find value `amout` in this scope',
      level: 'error',
      code: { code: 'E0425', explanation: '...' },
      spans: [
        { file_name: 'src/lib.rs', line_start: 12, line_end: 12, column_start: 9, column_end: 14, is_primary: true, label: 'help: a local variable with a similar name exists: `amount`' },
      ],
      children: [{ message: 'a local variable with a similar name exists', level: 'help', spans: [], children: [] }],
      rendered: `error[E0425]: cannot find value \`amout\`\n  --> src/lib.rs:12:9\n   |\n  = note: in ${WORK}/src/lib.rs`,
    },
  }),
  JSON.stringify({
    reason: 'compiler-message',
    message: {
      message: 'mismatched types',
      level: 'error',
      code: { code: 'E0308' },
      spans: [
        {
          file_name: '/root/.cargo/registry/src/index.crates.io-1949cf8c6b5b557f/soroban-sdk-macros-27.0.6/src/lib.rs',
          line_start: 400, line_end: 400, column_start: 1, column_end: 5, is_primary: true,
          expansion: {
            span: { file_name: 'src/lib.rs', line_start: 7, line_end: 7, column_start: 1, column_end: 17, is_primary: false },
          },
        },
      ],
      children: [],
      rendered: 'error[E0308]: mismatched types\n --> /root/.cargo/registry/src/index.crates.io-1949cf8c6b5b557f/soroban-sdk-macros-27.0.6/src/lib.rs:400:1',
    },
  }),
  JSON.stringify({
    reason: 'compiler-message',
    message: { message: 'unused variable: `x`', level: 'warning', code: { code: 'unused_variables' }, spans: [{ file_name: 'src/lib.rs', line_start: 3, line_end: 3, column_start: 5, column_end: 6, is_primary: true }], children: [], rendered: 'warning: unused variable' },
  }),
  JSON.stringify({ reason: 'compiler-message', message: { message: 'aborting due to 2 previous errors', level: 'error', code: null, spans: [], children: [], rendered: 'error: aborting' } }),
  'error: the lock file needs to be updated but --locked was passed',
  JSON.stringify({ reason: 'build-finished', success: false }),
].join('\n');

test('parses rustc diagnostics with positions, errors first', () => {
  const r = parseCargoOutput(lines, WORK);
  assert.equal(r.success, false);
  assert.equal(r.diagnostics.length, 3);
  const [first, second, third] = r.diagnostics;
  assert.equal(first.level, 'error');
  assert.equal(first.line, 7, 'macro errors map back to the call site in src/lib.rs');
  assert.equal(second.code, 'E0425');
  assert.deepEqual([second.line, second.column, second.endLine, second.endColumn], [12, 9, 12, 14]);
  assert.ok(second.notes?.[0].startsWith('help:'));
  assert.equal(third.level, 'warning');
});

test('drops cargo noise and keeps non-JSON lines separately', () => {
  const r = parseCargoOutput(lines, WORK);
  assert.ok(!r.diagnostics.some((d) => d.message.startsWith('aborting')));
  assert.equal(r.other.length, 1);
});

test('scrubs server paths from rendered output', () => {
  const r = parseCargoOutput(lines, WORK);
  for (const d of r.diagnostics) {
    assert.ok(!d.rendered?.includes(WORK), d.rendered);
    assert.ok(!d.rendered?.includes('/root/'), d.rendered);
  }
  assert.equal(scrubPaths('see /opt/cargo/registry/src/x-1/foo/src/a.rs'), 'see <registry>/foo/src/a.rs');
});

test('tolerates empty and garbage output', () => {
  assert.deepEqual(parseCargoOutput('').diagnostics, []);
  assert.equal(parseCargoOutput('{not json').other.length, 1);
});
