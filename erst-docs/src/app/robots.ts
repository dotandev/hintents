// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import type { MetadataRoute } from 'next';
import { SITE_URL } from '@/lib/content';

export const dynamic = 'force-static';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: '*', allow: '/' },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
