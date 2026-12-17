// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import { ErstClient } from '@erstt/client';
import { xdr } from '@stellar/stellar-sdk';

export const NETWORKS = ['mainnet', 'testnet'] as const;
export type Network = (typeof NETWORKS)[number];

export const isNetwork = (v: string | null): v is Network => v === 'mainnet' || v === 'testnet';

const engineUrl = process.env.NEXT_PUBLIC_ERST_ENGINE_URL || undefined;
const clients = new Map<Network, ErstClient>();

export function client(network: Network): ErstClient {
  let c = clients.get(network);
  if (!c) {
    c = new ErstClient({ network, engineUrl });
    clients.set(network, c);
  }
  return c;
}

export const hasEngine = Boolean(engineUrl);

export type Input = { kind: 'hash'; hash: string } | { kind: 'envelope'; xdr: string } | { kind: 'invalid'; reason: string };

/** Classifies what the user pasted: a transaction hash, or a transaction envelope (XDR). */
export function parseInput(raw: string): Input {
  const v = raw.trim();
  if (!v) return { kind: 'invalid', reason: 'Paste a transaction hash or a transaction (XDR).' };
  if (/^[0-9a-fA-F]{64}$/.test(v)) return { kind: 'hash', hash: v.toLowerCase() };
  if (/^[A-Za-z0-9+/=\s]+$/.test(v) && v.length > 100) return { kind: 'envelope', xdr: v.replace(/\s+/g, '') };
  return {
    kind: 'invalid',
    reason: 'That is not a transaction hash (64 hexadecimal characters) or a transaction envelope (base64 XDR).',
  };
}

/**
 * A recent failed transaction from the network, so the example is always
 * real and still held by the RPC. `kind` prefers a contract call or a classic
 * operation.
 */
export async function recentFailure(network: Network, kind: 'contract' | 'payment'): Promise<string | null> {
  const c = client(network);
  const { sequence } = await c.rpc<{ sequence: number }>('getLatestLedger');
  const res = await c.rpc<{ transactions: { status: string; txHash: string; envelopeXdr: string }[] }>('getTransactions', {
    startLedger: sequence - 30,
    pagination: { limit: 200 },
  });
  const isContract = (envelope: string) => {
    try {
      return JSON.stringify(xdr.TransactionEnvelope.fromXdr(envelope, 'base64').toJson()).includes('invoke_host_function');
    } catch {
      return false;
    }
  };
  const failed = res.transactions.filter((t) => t.status === 'FAILED');
  const pick = failed.find((t) => (kind === 'contract' ? isContract(t.envelopeXdr) : !isContract(t.envelopeXdr))) ?? failed[0];
  return pick?.txHash ?? null;
}

const NETWORK_LABEL: Record<Network, string> = { mainnet: 'Mainnet', testnet: 'Testnet' };
export const networkLabel = (n: Network) => NETWORK_LABEL[n];

export const explorerUrl = (network: Network, hash: string) => `https://explorer.erstt.xyz/tx/${network}/${hash}`;
