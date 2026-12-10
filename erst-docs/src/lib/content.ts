// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// Reads the docs content from ../docs-site at build time. docs-site/ is the
// single source of truth: docs.json drives navigation, each page is an .mdx
// file next to it. Nothing here runs in the browser.

import fs from 'node:fs';
import path from 'node:path';

export const DOCS_DIR = path.join(process.cwd(), '..', 'docs-site');
export const REPO_EDIT_BASE = 'https://github.com/dotandev/hintents/edit/main/docs-site';
export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || 'https://docs.erstt.xyz').replace(/\/$/, '');

export type NavPage = { slug: string; title: string; href: string };
export type NavGroup = { group: string; pages: NavPage[] };
export type NavTab = { tab: string; groups: NavGroup[] };

type RawGroup = { group: string; pages: (string | RawGroup)[] };
type RawTab = { tab: string; groups: RawGroup[] };
type DocsJson = { name: string; description?: string; navigation: { tabs?: RawTab[]; groups?: RawGroup[] } };

export type Frontmatter = { title: string; description?: string; [key: string]: string | undefined };

let docsJsonCache: DocsJson | null = null;
function docsJson(): DocsJson {
  if (!docsJsonCache) {
    docsJsonCache = JSON.parse(fs.readFileSync(path.join(DOCS_DIR, 'docs.json'), 'utf8')) as DocsJson;
  }
  return docsJsonCache;
}

export function slugToHref(slug: string): string {
  return slug === 'index' ? '/' : `/${slug}/`;
}

export function pagePath(slug: string): string {
  return path.join(DOCS_DIR, `${slug}.mdx`);
}

export function readSource(slug: string): string {
  return fs.readFileSync(pagePath(slug), 'utf8');
}

// Minimal YAML frontmatter reader: the pages only use flat `key: "value"` pairs.
export function splitFrontmatter(raw: string): { data: Frontmatter; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
  const data: Frontmatter = { title: '' };
  if (!match) return { data, body: raw };
  for (const line of match[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    let value = kv[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1).replace(/\\"/g, '"');
    }
    data[kv[1]] = value;
  }
  return { data, body: raw.slice(match[0].length) };
}

const titleCache = new Map<string, Frontmatter>();
export function frontmatter(slug: string): Frontmatter {
  let fm = titleCache.get(slug);
  if (!fm) {
    fm = splitFrontmatter(readSource(slug)).data;
    if (!fm.title) fm.title = slug.split('/').pop() || slug;
    titleCache.set(slug, fm);
  }
  return fm;
}

function flattenGroup(g: RawGroup): NavPage[] {
  const out: NavPage[] = [];
  for (const p of g.pages) {
    if (typeof p === 'string') out.push({ slug: p, title: frontmatter(p).title, href: slugToHref(p) });
    else out.push(...flattenGroup(p));
  }
  return out;
}

export function navigation(): NavTab[] {
  const nav = docsJson().navigation;
  const tabs: RawTab[] = nav.tabs ?? [{ tab: 'Documentation', groups: nav.groups ?? [] }];
  return tabs.map((t) => ({
    tab: t.tab,
    groups: t.groups.map((g) => ({ group: g.group, pages: flattenGroup(g) })),
  }));
}

export function allPages(): NavPage[] {
  return navigation().flatMap((t) => t.groups.flatMap((g) => g.pages));
}

export function siteDescription(): string {
  return docsJson().description ?? '';
}

// Heading slugs. Must match docs-site/scripts/validate.mjs so that the
// `/page#anchor` links it checks resolve to the ids rendered here.
export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/<[^>]+>/g, '')
    .replace(/[`*_~]/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s/g, '-');
}
