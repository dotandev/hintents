// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// The published JSON Schema must describe exactly what the code produces.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import Ajv2020 from 'ajv/dist/2020.js';
import { CAUSES, analyzeSimulation, analyzeTransaction } from '../src/index.js';
import { loadCorpus } from './corpus.js';

const schema = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'schema', 'analysis.schema.json'), 'utf8'));
const ajv = new Ajv2020.default({ allErrors: true, strict: false });
const validate = ajv.compile(schema);

test('the schema lists exactly the taxonomy causes', () => {
  assert.deepEqual([...schema.$defs.cause.properties.code.enum].sort(), Object.keys(CAUSES).sort());
});

test('every corpus analysis validates against the schema', () => {
  const bad: string[] = [];
  for (const tx of loadCorpus()) {
    const a = analyzeTransaction(tx);
    if (!validate(a)) bad.push(`${tx.hash}: ${ajv.errorsText(validate.errors)}`);
  }
  assert.deepEqual(bad.slice(0, 5), []);
});

test('simulation analyses validate against the schema', () => {
  for (const name of ['simulation-transfer-ok', 'simulation-transfer-insufficient']) {
    const f = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', `${name}.json`), 'utf8'));
    const a = analyzeSimulation({ network: f.network, envelopeXdr: f.envelopeXdr, simulation: f.simulation });
    assert.ok(validate(a), `${name}: ${ajv.errorsText(validate.errors)}`);
  }
});

test('a pre-sign analysis with findings validates against the schema', async () => {
  const { evaluateRisks, verdict } = await import('../src/index.js');
  const f = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'simulation-transfer-insufficient.json'), 'utf8'));
  const a = analyzeSimulation({ network: f.network, envelopeXdr: f.envelopeXdr, simulation: f.simulation });
  const findings = evaluateRisks(a);
  const withFindings = { ...a, findings, verdict: verdict(findings) };
  assert.ok(validate(withFindings), ajv.errorsText(validate.errors));
});
