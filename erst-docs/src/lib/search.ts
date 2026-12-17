// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import { allPages, navigation, readSource, slugify, splitFrontmatter } from './content';
import type { SearchDoc } from '@/components/SearchDialog';

const MAX_TEXT = 6000;

function plainText(body: string): string {
  return body
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, ' ')
    .replace(/^```.*$/gm, ' ')
    .replace(/<\/?[A-Z][A-Za-z]*(\s[^>]*)?\/?>/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*\|?\s*-{3,}.*$/gm, ' ')
    .replace(/[|*`>#]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildSearchIndex(): SearchDoc[] {
  const groupOf = new Map<string, string>();
  for (const t of navigation()) for (const g of t.groups) for (const p of g.pages) groupOf.set(p.slug, g.group);

  return allPages().map((p) => {
    const { data, body } = splitFrontmatter(readSource(p.slug));
    const noCode = body.replace(/```[\s\S]*?```/g, '');
    const used = new Map<string, number>();
    const headings = [...noCode.matchAll(/^#{2,3}\s+(.+)$/gm)].map((m) => {
      const text = m[1].replace(/[`*_]/g, '').trim();
      let id = slugify(m[1]) || 'section';
      const seen = used.get(id) ?? 0;
      used.set(id, seen + 1);
      if (seen > 0) id = `${id}-${seen}`;
      return { id, text };
    });
    return {
      u: p.href,
      t: data.title || p.title,
      g: groupOf.get(p.slug) ?? '',
      d: data.description ?? '',
      h: headings,
      x: plainText(body).slice(0, MAX_TEXT),
    };
  });
}
