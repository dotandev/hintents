// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Account, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { RULES, analyzeSimulation, analyzeTransaction, evaluateRisks, verdict, type TransactionAnalysis } from '../src/index.js';
import { loadCorpus } from './corpus.js';

const fixture = (name: string) => JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', `${name}.json`), 'utf8'));
const ids = (a: TransactionAnalysis, ctx = {}) => evaluateRisks(a, ctx).map((f) => f.rule);

const USER = 'GUSERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAUSER';
const DEX = 'CDEXAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADEX';
const TOKEN = 'CTOKENAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAATOKEN';

/** A minimal successful simulated analysis to build cases on. */
function base(over: Partial<TransactionAnalysis> = {}): TransactionAnalysis {
  return {
    schema: 'erst.analysis/1', network: 'testnet', hash: null, source: 'simulation',
    outcome: { kind: 'success' }, operations: [{ index: 0, type: 'invoke_host_function', source: USER, summary: 'Call swap', invocation: { contractId: DEX, function: 'swap', args: [] } }],
    effects: [], approvals: [], authorizations: [], returnValue: null,
    fees: { charged: null, max: '100000', resource: null, payer: USER }, unrecognizedEvents: 0,
    ...over,
  };
}

test('there are at least 15 rules, with unique ids', () => {
  assert.ok(RULES.length >= 15);
  assert.equal(new Set(RULES.map((r) => r.id)).size, RULES.length);
});

test('a predicted failure blocks', () => {
  const f = fixture('simulation-transfer-insufficient');
  const a = analyzeSimulation({ network: f.network, envelopeXdr: f.envelopeXdr, simulation: f.simulation });
  const findings = evaluateRisks(a);
  assert.equal(findings[0]?.rule, 'outcome.will-fail');
  assert.equal(verdict(findings), 'block');
});

test('an ordinary transfer proceeds', () => {
  const f = fixture('simulation-transfer-ok');
  const a = analyzeSimulation({ network: f.network, envelopeXdr: f.envelopeXdr, simulation: f.simulation });
  assert.equal(verdict(evaluateRisks(a, { account: f.from })), 'proceed');
});

test('closing an account and handing over signing power are flagged (real envelopes)', () => {
  const me = Keypair.random().publicKey();
  const attacker = Keypair.random().publicKey();
  const build = (op: ReturnType<typeof Operation.accountMerge>) =>
    new TransactionBuilder(new Account(me, '0'), { fee: '100', networkPassphrase: Networks.TESTNET }).addOperation(op).setTimeout(0).build().toXDR();
  const merge = analyzeSimulation({ network: 'testnet', envelopeXdr: build(Operation.accountMerge({ destination: attacker })), simulation: {} });
  assert.ok(ids(merge).includes('account.merge'));
  assert.match(merge.operations[0]?.summary ?? '', /Close account .* and send all its XLM/);

  const takeover = analyzeSimulation({
    network: 'testnet',
    envelopeXdr: build(Operation.setOptions({ masterWeight: 0, signer: { ed25519PublicKey: attacker, weight: 1 } })),
    simulation: {},
  });
  const f = evaluateRisks(takeover, { account: me }).find((x) => x.rule === 'account.control-change');
  assert.equal(f?.severity, 'danger');
  assert.ok(f?.evidence.some((e) => e.value.includes(attacker)));
  assert.equal(verdict(evaluateRisks(takeover, { account: me })), 'confirm');
});

test('approval rules: unlimited is danger, a normal one is info, long-lived needs the current ledger', () => {
  const asset = { id: TOKEN, code: 'USDC', issuer: null, decimals: 7 };
  const a = base({
    approvals: [
      { owner: USER, spender: DEX, asset, amount: '170141183460469231731687303715884105727', display: null, liveUntilLedger: 2_000_000 },
      { owner: USER, spender: DEX, asset, amount: '500000000', display: '50', liveUntilLedger: 1_000_100 },
    ],
  });
  const r = ids(a);
  assert.ok(r.includes('approval.unlimited'));
  assert.ok(r.includes('approval.granted'));
  assert.ok(!r.includes('approval.long-lived'), 'no current ledger, no age judgment');
  assert.ok(ids(a, { currentLedger: 1_000_000 }).includes('approval.long-lived'));
});

test('auth rules: extra calls into other contracts and token movements on the signer', () => {
  const a = base({
    authorizations: [{
      signer: USER, credentials: 'address', expirationLedger: 1_000_050, callCount: 3,
      root: {
        kind: 'contract_call', contractId: DEX, function: 'swap', args: [],
        children: [
          { kind: 'contract_call', contractId: TOKEN, function: 'transfer', args: [USER, DEX, '2500000000'], children: [] },
          { kind: 'contract_call', contractId: 'COTHER', function: 'sweep', args: [], children: [] },
        ],
      },
    }],
  });
  const findings = evaluateRisks(a, { account: USER, currentLedger: 1_000_000, tokens: { [TOKEN]: { code: 'USDC', decimals: 7 } } });
  const extra = findings.find((f) => f.rule === 'auth.extra-calls');
  assert.equal(extra?.evidence.length, 1, 'the token transfer is expected; only the other call counts');
  assert.match(extra?.evidence[0]?.value ?? '', /^sweep on/);
  assert.match(findings.find((f) => f.rule === 'auth.token-movement')?.title ?? '', /may move 250 USDC from your account/);
  assert.ok(!findings.some((f) => f.rule === 'auth.long-lived'), '50 ledgers is short');

  const long = base({ authorizations: [{ ...a.authorizations[0]!, expirationLedger: 1_000_000 + 3 * 17_280 }] });
  assert.match(evaluateRisks(long, { currentLedger: 1_000_000 }).find((f) => f.rule === 'auth.long-lived')?.title ?? '', /about 3 days/);
});

test('contract facts: unverified, single-key upgrade and new contracts, unless allowlisted', () => {
  const ctx = {
    currentLedger: 2_000_000,
    contracts: { [DEX]: { verifiedBuild: false, upgradeAuthority: { kind: 'single_key' as const, address: 'GADMIN' }, deployedLedger: 1_990_000 } },
  };
  const r = ids(base(), ctx);
  for (const id of ['contract.unverified', 'contract.single-key-upgrade', 'contract.new']) assert.ok(r.includes(id), id);
  assert.deepEqual(ids(base(), { ...ctx, allowlist: [DEX] }).filter((x) => x.startsWith('contract.')), []);
  // Unknown facts stay silent: no guess about verification.
  assert.deepEqual(ids(base()).filter((x) => x.startsWith('contract.')), []);
});

test('address rules: a look-alike recipient is danger, a new one is info, denylists block', () => {
  const known = 'GBOBXXXXAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ7RA';
  const twin = 'GBOBXXXXZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZQ7RA';
  const send = (to: string) => base({ operations: [{ index: 0, type: 'payment', source: USER, summary: 'Pay', destination: to }] });
  assert.ok(ids(send(twin), { knownAddresses: [known] }).includes('address.lookalike'));
  assert.ok(!ids(send(known), { knownAddresses: [known] }).includes('address.lookalike'));
  assert.ok(ids(send('GNEWAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAANEW'), { knownAddresses: [known] }).includes('address.first-time'));
  assert.ok(!ids(send(twin)).includes('address.lookalike'), 'no history, no look-alike claim');
  const blocked = evaluateRisks(send(twin), { denylist: { [twin]: 'Reported drainer' } });
  assert.equal(verdict(blocked), 'block');
  assert.equal(verdict(evaluateRisks(base(), { denylist: { [DEX]: 'Phishing contract' } })), 'block');
});

test('a high fee limit is flagged', () => {
  assert.ok(ids(base({ fees: { charged: null, max: '250000000', resource: null, payer: USER } })).includes('fee.high'));
});

test('findings are ordered most severe first', () => {
  const a = base({ unrecognizedEvents: 2, fees: { charged: null, max: '250000000', resource: null, payer: USER } });
  const sev = evaluateRisks(a, { denylist: { [DEX]: 'x' } }).map((f) => f.severity);
  assert.deepEqual(sev, [...sev].sort((x, y) => ['danger', 'warn', 'info'].indexOf(x) - ['danger', 'warn', 'info'].indexOf(y)));
});

test('corpus: routine swaps do not ask for extra confirmation', () => {
  let successes = 0;
  let confirm = 0;
  for (const tx of loadCorpus()) {
    if (tx.status !== 'SUCCESS') continue;
    successes++;
    if (verdict(evaluateRisks(analyzeTransaction(tx))) !== 'proceed') confirm++;
  }
  // Warnings that fire on ordinary traffic train people to click through.
  assert.ok(confirm / successes < 0.05, `${confirm} of ${successes} real successful transactions asked for confirmation`);
});

test('corpus: no real transaction is blocked without a denylist', () => {
  for (const tx of loadCorpus()) {
    const findings = evaluateRisks(analyzeTransaction(tx));
    assert.ok(!findings.some((f) => f.blocking), `${tx.hash}: ${findings.filter((f) => f.blocking).map((f) => f.rule)}`);
  }
});

test('classic envelopes are decoded, not simulated, and still get account-control findings', async () => {
  const { analyzeEnvelope, isSorobanEnvelope } = await import('../src/index.js');
  const me = Keypair.random().publicKey();
  const attacker = Keypair.random().publicKey();
  const xdr = new TransactionBuilder(new Account(me, '0'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.setOptions({ masterWeight: 0, signer: { ed25519PublicKey: attacker, weight: 1 } }))
    .setTimeout(0).build().toXDR();
  assert.equal(isSorobanEnvelope(xdr), false);
  const a = analyzeEnvelope({ network: 'testnet', envelopeXdr: xdr });
  assert.equal(a.outcome.kind, 'unknown');
  const findings = evaluateRisks(a, { account: me });
  assert.ok(!findings.some((f) => f.rule === 'outcome.will-fail'), 'not simulating is not a predicted failure');
  assert.equal(findings[0]?.rule, 'account.control-change');
  assert.equal(verdict(findings), 'confirm');
});
