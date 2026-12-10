// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import { permanentRedirect } from 'next/navigation';

// Old registry URLs (/package/<contract-id>) now point at the contract page.
// The old registry was testnet-only, so testnet is the right default.
export default async function LegacyPackagePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  permanentRedirect(`/contract/testnet/${encodeURIComponent(id)}`);
}
