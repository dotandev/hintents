// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { isNetworkId } from '@/lib/networks';
import DiffView from '@/components/diff/DiffView';

export const metadata = {
  title: 'Compare contract versions · Erstt explorer',
  description: 'Diff two Soroban contract specs and see which changes break callers before you upgrade.',
};

type Search = Promise<{ [key: string]: string | string[] | undefined }>;

export default async function DiffPage({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v : '');
  const network = isNetworkId(sp.network) ? sp.network : 'testnet';
  return <DiffView initialNetwork={network} initialA={one(sp.a)} initialB={one(sp.b)} />;
}
