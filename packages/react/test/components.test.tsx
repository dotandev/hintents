// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { analyzeSimulation, evaluateRisks, verdict } from '@erstt/core';
import { ErstClient } from '@erstt/client';
import { FixPanel, Findings, SigningReview, TransactionView, canApprove, sep7Link } from '../src/index.js';

const fixture = (name: string) => JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'core', 'test', 'fixtures', `${name}.json`), 'utf8'));
const analysis = (name: string) => {
  const f = fixture(name);
  const a = analyzeSimulation({ network: f.network, envelopeXdr: f.envelopeXdr, simulation: f.simulation });
  const findings = evaluateRisks(a);
  return { ...a, findings, verdict: verdict(findings) };
};
const client = new ErstClient({ network: 'testnet', rpcUrl: 'http://localhost:8000' });
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test('TransactionView: a predicted failure leads with the cause and the next step', () => {
  const html = text(renderToStaticMarkup(<TransactionView analysis={analysis('simulation-transfer-insufficient')} />));
  assert.match(html, /Would fail Not enough funds/);
  assert.match(html, /What to do: Add XLM to the account, or lower the amount/);
  assert.match(html, /Do not sign this transaction/);
  assert.match(html, /Nothing would move, because the transaction would fail/);
});

test('TransactionView: a successful preview shows both sides and who approves', () => {
  const f = fixture('simulation-transfer-ok');
  const html = text(renderToStaticMarkup(<TransactionView analysis={analysis('simulation-transfer-ok')} />));
  assert.match(html, /Would succeed/);
  assert.match(html, /−50 XLM/);
  assert.match(html, /\+50 XLM/);
  assert.match(html, new RegExp(`${f.from.slice(0, 4)}…${f.from.slice(-4)}.*approves transfer`));
});

test('TransactionView: developer details can be hidden', () => {
  const a = analysis('simulation-transfer-ok');
  assert.match(renderToStaticMarkup(<TransactionView analysis={a} />), /Developer details/);
  assert.doesNotMatch(renderToStaticMarkup(<TransactionView analysis={a} hideDeveloperDetails />), /Developer details/);
});

test('Findings: severity labels and the verdict line', () => {
  const html = text(renderToStaticMarkup(<Findings findings={analysis('simulation-transfer-insufficient').findings} verdict="block" />));
  assert.match(html, /Danger This transaction will fail/);
  assert.match(html, /Do not sign this transaction/);
});

test('FixPanel: renders nothing for a transaction that did not fail', () => {
  assert.equal(renderToStaticMarkup(<FixPanel client={client} envelopeXdr="x" analysis={analysis('simulation-transfer-ok')} />), '');
  assert.match(renderToStaticMarkup(<FixPanel client={client} envelopeXdr="x" analysis={analysis('simulation-transfer-insufficient')} />), /Find a fix/);
});

test('SigningReview: starts by checking, with a way out', () => {
  const html = text(renderToStaticMarkup(<SigningReview client={client} envelopeXdr="AAAA" onApprove={() => {}} onReject={() => {}} />));
  assert.match(html, /Checking this transaction against the live network/);
  assert.match(html, /Cancel/);
});

test('the verdict rule: block never, confirm after acknowledgement, proceed always', () => {
  assert.equal(canApprove('block', true), false);
  assert.equal(canApprove('confirm', false), false);
  assert.equal(canApprove('confirm', true), true);
  assert.equal(canApprove('proceed', false), true);
});

test('sep7Link: testnet carries its passphrase, mainnet does not', () => {
  assert.match(sep7Link('AAAA', 'testnet'), /^web\+stellar:tx\?xdr=AAAA&network_passphrase=Test%20SDF%20Network/);
  assert.equal(sep7Link('AA+/', 'mainnet'), 'web+stellar:tx?xdr=AA%2B%2F');
});

test('ReviewSheet: "confirm" asks for an acknowledgement before signing', async () => {
  const { ReviewSheet } = await import('../src/index.js');
  const { Account, Keypair, Networks, Operation, TransactionBuilder } = await import('@stellar/stellar-sdk');
  const { analyzeEnvelope } = await import('@erstt/core');
  const me = Keypair.random().publicKey();
  const xdr = new TransactionBuilder(new Account(me, '0'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.accountMerge({ destination: Keypair.random().publicKey() })).setTimeout(0).build().toXDR();
  const a = analyzeEnvelope({ network: 'testnet', envelopeXdr: xdr });
  const findings = evaluateRisks(a, { account: me });
  const html = renderToStaticMarkup(<ReviewSheet analysis={{ ...a, findings, verdict: verdict(findings) }} onApprove={() => {}} onReject={() => {}} />);
  assert.match(text(html), /I have read the points above and want to sign/);
  assert.match(html, /<button[^>]*disabled[^>]*>Sign anyway<\/button>/);
});

test('ReviewSheet: "block" offers only Close', async () => {
  const { ReviewSheet } = await import('../src/index.js');
  const html = text(renderToStaticMarkup(<ReviewSheet analysis={analysis('simulation-transfer-insufficient')} onApprove={() => {}} onReject={() => {}} />));
  assert.match(html, /Close/);
  assert.doesNotMatch(html, /Sign anyway| Sign /);
});
