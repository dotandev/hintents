// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import type { MetadataRoute } from 'next';
import { allPages, SITE_URL } from '@/lib/content';

export const dynamic = 'force-static';

export default function sitemap(): MetadataRoute.Sitemap {
  return allPages().map((p) => ({ url: `${SITE_URL}${p.href}` }));
}
