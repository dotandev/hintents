// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { xdr } from '@stellar/stellar-base';
import { RequestError, validateRunRequest } from '../requestValidation';
import { decodeScVal, parseArgs } from '../scval';
import { buildSimRequest, classifyError, interpretSimResponse, parseSimStdout, PLAYGROUND_CONTRACT_ID } from '../simulate';

const CODE = 'pub fn hello(env: Env, to: Symbol) -> Symbol { to }\npub fn transfer(env: Env, from: Address, amount: i128) {}';
const ALICE = 'GBWYZUYBRFA7FBPEZKP2ADBPR6QPECHI7TFUZEBNZSLRF2E2RHAIAJDM';

test('validates a run request and builds ScVals', () => {
  const v = validateRunRequest({
    code: CODE,
    function: 'transfer',
    args: [{ type: 'address', value: ALICE }, 'i128:-250'],
  });
  assert.equal(v.fn, 'transfer');
  assert.equal(v.args[0].switch().name, 'scvAddress');
  assert.equal(decodeScVal(v.args[1]).display, '-250');
});

test('rejects bad bodies with user-facing messages', () => {
  const bad: unknown[] = [
    null,
    { code: '' },
    { code: CODE, function: 'no such' },
    { code: CODE, function: 'missing' },
    { code: CODE, function: 'hello', args: 'symbol:x' },
    { code: CODE, function: 'hello', args: ['u32:-1'] },
    { code: CODE, function: 'hello', args: ['symbol:has space'] },
    { code: CODE, function: 'hello', args: [{ type: 'address', value: 'GNOTANADDRESS' }] },
    { code: CODE, function: 'hello', args: [{ type: 'float', value: 1.5 }] },
    { code: CODE, function: 'hello', args: new Array(17).fill('u32:1') },
  ];
  for (const body of bad) assert.throws(() => validateRunRequest(body), RequestError, JSON.stringify(body)?.slice(0, 80));
});

test('a function name inside a comment does not count as defined', () => {
  assert.throws(() => validateRunRequest({ code: '// fn ghost(\n' + CODE, function: 'ghost' }), RequestError);
});

test('parses nested vec and map arguments within limits', () => {
  const [v] = parseArgs([{ type: 'map', value: [['symbol:a', { type: 'vec', value: ['u32:1', 'bool:true'] }]] }]);
  assert.equal(decodeScVal(v).display, '{a: [1, true]}');
  assert.equal(decodeScVal(parseArgs(['u128:340282366920938463463374607431768211455'])[0]).display, '340282366920938463463374607431768211455');
  assert.throws(() => parseArgs(['u128:340282366920938463463374607431768211456']));
});

test('builds a decodable erst-sim request', () => {
  const wasm = Buffer.from('0061736d01000000', 'hex');
  const req = buildSimRequest(wasm, 'hello', parseArgs(['symbol:world']));
  const env = xdr.TransactionEnvelope.fromXDR(req.envelope_xdr, 'base64');
  const op = env.v1().tx().operations()[0];
  const invoke = op.body().invokeHostFunctionOp().hostFunction().invokeContract();
  assert.equal(invoke.functionName().toString(), 'hello');
  assert.deepEqual(Buffer.from(invoke.contractAddress().contractId() as unknown as Uint8Array), PLAYGROUND_CONTRACT_ID);
  const kinds = Object.keys(req.ledger_entries).map((k) => xdr.LedgerKey.fromXDR(k, 'base64').switch().name).sort();
  assert.deepEqual(kinds, ['contractCode', 'contractData', 'ttl', 'ttl']);
  assert.equal(req.enable_optimization_advisor, false);
  assert.equal(req.result_meta_xdr, '');
});

test('interprets success: return value from fn_return, contract events, budget', () => {
  const sym = (s: string) => xdr.ScVal.scvSymbol(s).toXDR('base64');
  const stdout = 'noise\n' + JSON.stringify({
    status: 'success',
    events: [],
    logs: ['Host Initialized with Budget: huge', 'Result: U32(3)'],
    diagnostic_events: [
      { event_type: 'diagnostic', topics: [sym('fn_call'), sym('hello')], data: sym('x'), in_successful_contract_call: true },
      { event_type: 'contract', contract_id: 'ab', topics: [sym('transfer')], data: xdr.ScVal.scvI32(5).toXDR('base64'), in_successful_contract_call: true },
      { event_type: 'diagnostic', topics: [sym('fn_return'), sym('hello')], data: xdr.ScVal.scvU32(3).toXDR('base64'), in_successful_contract_call: true },
    ],
    budget_usage: { cpu_instructions: 1000, memory_bytes: 2000, cpu_limit: 100000000, memory_limit: 50000000, operations_count: 1, cpu_usage_percent: 0, memory_usage_percent: 0 },
  });
  const raw = parseSimStdout(stdout);
  assert.ok(raw);
  const r = interpretSimResponse(raw, 'hello');
  assert.equal(r.ok, true);
  assert.deepEqual(r.returnValue, { type: 'u32', display: '3' });
  assert.equal(r.events.length, 1);
  assert.equal(r.events[0].topics[0].display, 'transfer');
  assert.equal(r.logs.some((l) => l.startsWith('Host Initialized')), false);
  assert.equal(r.budget?.cpuInstructions, 1000);
});

test('classifies host errors and extracts the contract error code', () => {
  const structured = JSON.stringify({ error_type: 'HostError', message: 'HostError: Error(Contract, #1)\n\nEvent log...', details: null });
  assert.deepEqual(
    { kind: classifyError(structured).kind, code: classifyError(structured).contractCode },
    { kind: 'contract', code: 1 },
  );
  const auth = classifyError('HostError: Error(Auth, InvalidAction)');
  assert.equal(auth.kind, 'auth');
  assert.equal(auth.hostCode, 'InvalidAction');
  assert.equal(classifyError('HostError: Error(Budget, ExceededLimit)').kind, 'budget');
  assert.equal(classifyError('HostError: Error(WasmVm, InvalidAction) wasm trap').kind, 'trap');
  assert.equal(classifyError('slow', 'ERR_TIMEOUT').kind, 'timeout');
});
