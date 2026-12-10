// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import { buildSearchIndex } from '@/lib/search';

// Written once at build time to out/search-index.json.
export const dynamic = 'force-static';

export function GET() {
  return Response.json(buildSearchIndex());
}
