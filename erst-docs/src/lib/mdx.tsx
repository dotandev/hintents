// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import { cache } from 'react';
import { evaluate } from '@mdx-js/mdx';
import * as runtime from 'react/jsx-runtime';
import remarkGfm from 'remark-gfm';
import { readSource, splitFrontmatter, type Frontmatter } from './content';
import { rehypeDocs, type TocItem } from './rehype';
import { mdxComponents } from '@/components/mdx';

export type CompiledPage = {
  frontmatter: Frontmatter;
  toc: TocItem[];
  content: React.ReactNode;
};

// Memoised per build worker: metadata and the page body share one compile.
export const compilePage = cache(async function compilePage(slug: string): Promise<CompiledPage> {
  const { data, body } = splitFrontmatter(readSource(slug));
  const toc: TocItem[] = [];
  let mod;
  try {
    mod = await evaluate(body, {
      ...runtime,
      remarkPlugins: [remarkGfm],
      rehypePlugins: [[rehypeDocs, { toc }]],
    });
  } catch (err) {
    throw new Error(`Failed to compile docs-site/${slug}.mdx: ${(err as Error).message}`);
  }
  const Content = mod.default;
  return { frontmatter: data, toc, content: <Content components={mdxComponents} /> };
});
