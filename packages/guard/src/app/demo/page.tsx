// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

'use client';

import { ErstBlockedError, ErstRejectedError, withErstReview, type TransactionSigner } from '@erstt/client';
import { useReviewer } from '@erstt/react';
import { Account, Address, Asset, Keypair, Networks, Operation, TransactionBuilder, nativeToScVal, rpc } from '@stellar/stellar-sdk';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { client } from '@/lib/erst';
import styles from './demo.module.css';

const RPC = 'https://soroban-testnet.stellar.org';
const XLM = Asset.native().contractId(Networks.TESTNET);

type Accounts = { me: Keypair; friend: string };

interface Scenario {
  id: string;
  label: string;
  expect: string;
  build: (a: Accounts, server: rpc.Server) => Promise<string>;
}

async function sourceAccount(server: rpc.Server, address: string) {
  const acc = await server.getAccount(address);
  return new Account(address, acc.sequenceNumber());
}

const SCENARIOS: Scenario[] = [
  {
    id: 'pay',
    label: 'Send 50 XLM to a friend',
    expect: 'Should go through: the review shows what moves and who approves.',
    async build({ me, friend }, server) {
      const tx = new TransactionBuilder(await sourceAccount(server, me.publicKey()), { fee: '100000', networkPassphrase: Networks.TESTNET })
        .addOperation(Operation.invokeContractFunction({ contract: XLM, function: 'transfer', args: [new Address(me.publicKey()).toScVal(), new Address(friend).toScVal(), nativeToScVal(500_000_000n, { type: 'i128' })] }))
        .setTimeout(300)
        .build();
      return (await server.prepareTransaction(tx)).toXDR();
    },
  },
  {
    id: 'overspend',
    label: 'Send 1,000,000 XLM (more than the account has)',
    expect: 'Would fail: Erstt blocks it before the wallet is asked to sign.',
    async build({ me, friend }, server) {
      return new TransactionBuilder(await sourceAccount(server, me.publicKey()), { fee: '1000000', networkPassphrase: Networks.TESTNET })
        .addOperation(Operation.invokeContractFunction({ contract: XLM, function: 'transfer', args: [new Address(me.publicKey()).toScVal(), new Address(friend).toScVal(), nativeToScVal(10_000_000_000_000n, { type: 'i128' })] }))
        .setTimeout(300)
        .build()
        .toXDR();
    },
  },
  {
    id: 'takeover',
    label: 'An app asks you to "verify" your account',
    expect: 'Actually adds a stranger as signer and disables your key: Erstt flags it as danger.',
    async build({ me }, server) {
      return new TransactionBuilder(await sourceAccount(server, me.publicKey()), { fee: '100', networkPassphrase: Networks.TESTNET })
        .addOperation(Operation.setOptions({ masterWeight: 0, signer: { ed25519PublicKey: Keypair.random().publicKey(), weight: 1 } }))
        .setTimeout(300)
        .build()
        .toXDR();
    },
  },
  {
    id: 'merge',
    label: 'An app asks you to "migrate" your account',
    expect: 'Actually closes the account and sends all its XLM away: Erstt flags it.',
    async build({ me }, server) {
      return new TransactionBuilder(await sourceAccount(server, me.publicKey()), { fee: '100', networkPassphrase: Networks.TESTNET })
        .addOperation(Operation.accountMerge({ destination: Keypair.random().publicKey() }))
        .setTimeout(300)
        .build()
        .toXDR();
    },
  },
];

type Log = { kind: 'info' | 'ok' | 'bad'; text: string; link?: string };

export default function WalletDemo() {
  const [accounts, setAccounts] = useState<Accounts | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [log, setLog] = useState<Log[]>([]);
  const [signed, setSigned] = useState<{ xdr: string; scenario: string } | null>(null);
  const { review, dialog } = useReviewer();
  const server = useMemo(() => new rpc.Server(RPC), []);
  const push = (l: Log) => setLog((prev) => [l, ...prev].slice(0, 20));

  // The stand-in wallet: signs with the demo key. A real app would wrap
  // StellarWalletsKit the same way.
  const wallet = useMemo<TransactionSigner | null>(() => {
    if (!accounts) return null;
    const raw: TransactionSigner = {
      async signTransaction(xdr) {
        const tx = TransactionBuilder.fromXDR(xdr, Networks.TESTNET);
        tx.sign(accounts.me);
        return { signedTxXdr: tx.toXDR(), signerAddress: accounts.me.publicKey() };
      },
    };
    return withErstReview(raw, { client: client('testnet'), review });
  }, [accounts, review]);

  const start = async () => {
    setBusy('setup');
    try {
      const me = Keypair.random();
      const friend = Keypair.random();
      for (const k of [me, friend]) {
        const r = await fetch(`https://friendbot.stellar.org/?addr=${k.publicKey()}`);
        if (!r.ok) throw new Error(`Friendbot answered ${r.status}`);
      }
      setAccounts({ me, friend: friend.publicKey() });
      push({ kind: 'info', text: `Demo wallet ${me.publicKey().slice(0, 6)}… funded with 10,000 testnet XLM.` });
    } catch (e) {
      push({ kind: 'bad', text: `Could not create the demo wallet: ${(e as Error).message}` });
    } finally {
      setBusy(null);
    }
  };

  const run = async (s: Scenario) => {
    if (!accounts || !wallet) return;
    setBusy(s.id);
    setSigned(null);
    try {
      const xdr = await s.build(accounts, server);
      const { signedTxXdr } = await wallet.signTransaction(xdr, { networkPassphrase: Networks.TESTNET, address: accounts.me.publicKey() });
      push({ kind: 'ok', text: `${s.label}: you approved, and the wallet signed it.` });
      setSigned({ xdr: signedTxXdr, scenario: s.label });
    } catch (e) {
      if (e instanceof ErstBlockedError) push({ kind: 'bad', text: `${s.label}: blocked by Erstt. ${e.message}. The wallet was never asked to sign.` });
      else if (e instanceof ErstRejectedError) push({ kind: 'info', text: `${s.label}: you rejected it. Nothing was signed.` });
      else push({ kind: 'bad', text: `${s.label}: ${(e as Error).message}` });
    } finally {
      setBusy(null);
    }
  };

  const submit = async () => {
    if (!signed) return;
    setBusy('submit');
    try {
      const tx = TransactionBuilder.fromXDR(signed.xdr, Networks.TESTNET);
      const sent = await server.sendTransaction(tx);
      if (sent.status === 'ERROR') throw new Error('the network rejected it');
      let status = 'PENDING';
      for (let i = 0; i < 20 && status !== 'SUCCESS' && status !== 'FAILED'; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        status = (await server.getTransaction(sent.hash)).status;
      }
      push({ kind: status === 'SUCCESS' ? 'ok' : 'bad', text: `Submitted to testnet: ${status}.`, link: `/tx/?network=testnet&hash=${sent.hash}` });
      setSigned(null);
    } catch (e) {
      push({ kind: 'bad', text: `Submit failed: ${(e as Error).message}` });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={styles.page}>
      {dialog}
      <section className={styles.intro}>
        <h1 className={styles.h1}>What a wallet with Erstt looks like</h1>
        <p className={styles.lede}>
          This page plays the part of a wallet that wraps its signer with <code>withErstReview</code>. Pick something an app
          asks you to sign, and see what Erstt shows before the wallet signs it.
        </p>
        <p className={styles.small}>
          Testnet only. The demo creates its own throwaway account in this browser tab, funded by Friendbot. It never uses
          your keys or a real wallet.
        </p>
      </section>

      {!accounts ? (
        <button type="button" className={styles.primary} onClick={start} disabled={busy !== null}>
          {busy === 'setup' ? 'Creating a demo wallet…' : 'Create a demo wallet'}
        </button>
      ) : (
        <>
          <p className={styles.small}>
            Demo wallet <code>{accounts.me.publicKey()}</code>
          </p>
          <ul className={styles.scenarios}>
            {SCENARIOS.map((s) => (
              <li key={s.id}>
                <div>
                  <p className={styles.label}>{s.label}</p>
                  <p className={styles.small}>{s.expect}</p>
                </div>
                <button type="button" className={styles.primary} onClick={() => run(s)} disabled={busy !== null}>
                  {busy === s.id ? 'Checking…' : 'Sign'}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      {signed && (
        <div className={styles.signed}>
          <p>
            Signed: <strong>{signed.scenario}</strong>. In a real wallet this would now be submitted.
          </p>
          <button type="button" className={styles.primary} onClick={submit} disabled={busy !== null}>
            {busy === 'submit' ? 'Submitting…' : 'Submit to testnet'}
          </button>
        </div>
      )}

      {log.length > 0 && (
        <ol className={styles.log} aria-live="polite">
          {log.map((l, i) => (
            <li key={i} data-kind={l.kind}>
              {l.text} {l.link && <Link href={l.link}>Explain it</Link>}
            </li>
          ))}
        </ol>
      )}

      <section className={styles.code}>
        <h2>The integration</h2>
        <pre>{`const { review, dialog } = useReviewer();
const kit = withErstReview(StellarWalletsKit, { client: erst, review });
await kit.signTransaction(xdr, { networkPassphrase, address });`}</pre>
      </section>
    </div>
  );
}
