// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

export type NetworkId = 'testnet' | 'mainnet';

export interface NetworkConfig {
  id: NetworkId;
  label: string;
  passphrase: string;
  defaultRpcUrl: string;
  /** Other keyless, CORS-enabled public endpoints tried when the default fails. */
  fallbackRpcUrls: string[];
}

// Both default endpoints are public, keyless and send CORS headers, so the
// browser can call them directly. Checked with getLatestLedger and an OPTIONS
// preflight before they were chosen.
export const NETWORKS: Record<NetworkId, NetworkConfig> = {
  testnet: {
    id: 'testnet',
    label: 'Testnet',
    passphrase: 'Test SDF Network ; September 2015',
    defaultRpcUrl: 'https://soroban-testnet.stellar.org',
    fallbackRpcUrls: [],
  },
  mainnet: {
    id: 'mainnet',
    label: 'Mainnet',
    passphrase: 'Public Global Stellar Network ; September 2015',
    defaultRpcUrl: 'https://mainnet.sorobanrpc.com',
    fallbackRpcUrls: ['https://rpc.lightsail.network'],
  },
};

export const NETWORK_IDS: NetworkId[] = ['testnet', 'mainnet'];

export function isNetworkId(value: unknown): value is NetworkId {
  return value === 'testnet' || value === 'mainnet';
}

const RPC_OVERRIDE_KEY = (n: NetworkId) => `erst-explorer-rpc-${n}`;

/** The RPC URL the person chose for this network, or the public default. */
export function getRpcUrl(network: NetworkId): string {
  try {
    const stored = window.localStorage.getItem(RPC_OVERRIDE_KEY(network));
    if (stored && /^https?:\/\//.test(stored)) return stored;
  } catch {
    // Storage blocked: fall through to the default.
  }
  return NETWORKS[network].defaultRpcUrl;
}

/** Endpoints to try in order: the person's own endpoint only, or the public defaults. */
export function getRpcUrls(network: NetworkId): string[] {
  const chosen = getRpcUrl(network);
  if (chosen !== NETWORKS[network].defaultRpcUrl) return [chosen];
  return [chosen, ...NETWORKS[network].fallbackRpcUrls];
}

export function setRpcUrl(network: NetworkId, url: string | null) {
  try {
    if (!url || url === NETWORKS[network].defaultRpcUrl) {
      window.localStorage.removeItem(RPC_OVERRIDE_KEY(network));
    } else {
      window.localStorage.setItem(RPC_OVERRIDE_KEY(network), url);
    }
  } catch {
    // Not persisted; the caller still uses the value for this session.
  }
}
