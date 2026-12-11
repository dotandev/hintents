// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import WatchlistPage from '@/components/watchlist/Watchlist';

export const metadata = {
  title: 'Watchlist · Erstt explorer',
  description: 'Archive countdowns and health checks for the Soroban contracts you depend on.',
};

export default function Page() {
  return <WatchlistPage />;
}
