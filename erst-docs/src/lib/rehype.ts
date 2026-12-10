// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// One rehype pass over each page: gives every heading a slug id (collecting
// h2/h3 for the table of contents) and replaces every fenced code block with
// Shiki-highlighted HTML. Highlighting happens at build time and emits both
// light and dark colours as CSS variables, so no highlighting JS ships.

import type { Element, ElementContent, Root, RootContent } from 'hast';
import { createHighlighterCore, type HighlighterCore } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
import { slugify } from './content';

export type TocItem = { id: string; text: string; depth: 2 | 3 };

const LANGS: Record<string, string> = {
  bash: 'bash',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  console: 'bash',
  json: 'json',
  jsonc: 'json',
  toml: 'toml',
  powershell: 'powershell',
  ps1: 'powershell',
  rust: 'rust',
  rs: 'rust',
  go: 'go',
  ts: 'typescript',
  typescript: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  javascript: 'javascript',
  yaml: 'yaml',
  yml: 'yaml',
};

let highlighter: Promise<HighlighterCore> | null = null;
function getHighlighter(): Promise<HighlighterCore> {
  if (!highlighter) {
    highlighter = createHighlighterCore({
      themes: [import('@shikijs/themes/github-light'), import('@shikijs/themes/github-dark-default')],
      langs: [
        import('@shikijs/langs/bash'),
        import('@shikijs/langs/json'),
        import('@shikijs/langs/toml'),
        import('@shikijs/langs/powershell'),
        import('@shikijs/langs/rust'),
        import('@shikijs/langs/go'),
        import('@shikijs/langs/typescript'),
        import('@shikijs/langs/tsx'),
        import('@shikijs/langs/javascript'),
        import('@shikijs/langs/yaml'),
      ],
      engine: createJavaScriptRegexEngine(),
    });
  }
  return highlighter;
}

type AnyNode = Root | RootContent | ElementContent;

function textOf(node: AnyNode): string {
  if (node.type === 'text') return node.value;
  if ('children' in node && Array.isArray(node.children)) {
    return (node.children as AnyNode[]).map(textOf).join('');
  }
  return '';
}

function walk(node: AnyNode, visit: (el: Element, parent: AnyNode, index: number) => void) {
  if (!('children' in node) || !Array.isArray(node.children)) return;
  const kids = node.children as AnyNode[];
  for (let i = 0; i < kids.length; i++) {
    const child = kids[i];
    if (child.type === 'element') visit(child, node, i);
    walk(kids[i], visit);
  }
}

export function rehypeDocs(options: { toc: TocItem[] }) {
  return async (tree: Root) => {
    const used = new Map<string, number>();
    const codeBlocks: { parent: AnyNode; index: number; pre: Element }[] = [];

    walk(tree, (el, parent, index) => {
      const level = /^h([1-6])$/.exec(el.tagName);
      if (level) {
        const text = textOf(el).trim();
        let id = slugify(text) || 'section';
        const seen = used.get(id) ?? 0;
        used.set(id, seen + 1);
        if (seen > 0) id = `${id}-${seen}`;
        el.properties = { ...el.properties, id };
        const depth = Number(level[1]);
        if (depth === 2 || depth === 3) options.toc.push({ id, text, depth });
        if (depth >= 2) {
          el.children.push({
            type: 'element',
            tagName: 'a',
            properties: { href: `#${id}`, className: ['heading-anchor'], ariaHidden: 'true', tabIndex: -1 },
            children: [{ type: 'text', value: '#' }],
          });
        }
        return;
      }
      if (el.tagName === 'pre') {
        const code = el.children.find((c): c is Element => c.type === 'element' && c.tagName === 'code');
        if (code) codeBlocks.push({ parent, index, pre: el });
      }
    });

    if (codeBlocks.length === 0) return;
    const hl = await getHighlighter();

    for (const { parent, index, pre } of codeBlocks) {
      const code = pre.children.find((c): c is Element => c.type === 'element' && c.tagName === 'code')!;
      const classes = (code.properties?.className as string[] | undefined) ?? [];
      const rawLang = classes.find((c) => c.startsWith('language-'))?.slice('language-'.length) ?? '';
      const lang = LANGS[rawLang.toLowerCase()] ?? 'text';
      const meta = ((code.data as { meta?: string } | undefined)?.meta ?? '').trim();
      const source = textOf(code).replace(/\n$/, '');

      const hast = hl.codeToHast(source, {
        lang,
        themes: { light: 'github-light', dark: 'github-dark-default' },
        defaultColor: false,
      });
      const shikiPre = hast.children.find((c): c is Element => c.type === 'element' && c.tagName === 'pre');
      if (!shikiPre) continue;
      // Drop Shiki's inline background/colour so the block uses the site tokens.
      delete shikiPre.properties.style;
      delete shikiPre.properties.tabIndex;
      shikiPre.properties.dataTitle = meta;
      shikiPre.properties.dataLang = rawLang || 'text';
      shikiPre.properties.dataCode = source;
      (parent as Element).children[index] = shikiPre;
    }
  };
}
