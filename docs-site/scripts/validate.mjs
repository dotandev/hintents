// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// Validates the docs site without the Mintlify CLI:
//   - docs.json parses and every page it references exists
//   - every .mdx page is referenced from docs.json
//   - every internal link (/path or /path#anchor) points at an existing page,
//     and anchors match a heading on that page
//   - logo and favicon files exist
//   - JSX-like tags in prose are balanced for the Mintlify components we use
//
// Usage: node docs-site/scripts/validate.mjs

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const siteDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const errors = [];
const err = (m) => errors.push(m);

const docs = JSON.parse(fs.readFileSync(path.join(siteDir, "docs.json"), "utf8"));

// Collect navigation pages.
const navPages = [];
const walk = (n) => {
  if (Array.isArray(n)) return n.forEach(walk);
  if (typeof n === "string") return navPages.push(n);
  if (n && typeof n === "object") {
    for (const k of ["tabs", "groups", "pages", "anchors", "dropdowns"]) if (n[k]) walk(n[k]);
  }
};
walk(docs.navigation);

const pageFile = (p) => path.join(siteDir, `${p}.mdx`);
const dupes = navPages.filter((p, i) => navPages.indexOf(p) !== i);
for (const d of new Set(dupes)) err(`docs.json lists page twice: ${d}`);
for (const p of navPages) if (!fs.existsSync(pageFile(p))) err(`docs.json references missing page: ${p}`);

// All mdx files on disk.
const allPages = [];
const scan = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "scripts" || e.name.startsWith(".")) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) scan(full);
    else if (e.name.endsWith(".mdx")) allPages.push(path.relative(siteDir, full).replace(/\\/g, "/").replace(/\.mdx$/, ""));
  }
};
scan(siteDir);
for (const p of allPages) if (!navPages.includes(p)) err(`page not in docs.json navigation: ${p}`);

for (const asset of [docs.logo?.light, docs.logo?.dark, docs.favicon].filter(Boolean)) {
  if (!fs.existsSync(path.join(siteDir, asset))) err(`missing asset: ${asset}`);
}

// Heading slugs per page (github-slugger style, which Mintlify follows).
const slug = (s) =>
  s
    .toLowerCase()
    .replace(/<[^>]+>/g, "")
    .replace(/[`*_~]/g, "")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s/g, "-");

const stripCode = (src) => src.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "``");
const headings = {};
for (const p of allPages) {
  const src = fs.readFileSync(pageFile(p), "utf8").replace(/```[\s\S]*?```/g, "");
  headings[p] = new Set([...src.matchAll(/^#{1,6}\s+(.+)$/gm)].map((m) => slug(m[1])));
}

const components = ["Steps", "Step", "Tabs", "Tab", "CodeGroup", "CardGroup", "Card", "Note", "Warning", "Tip", "Info", "AccordionGroup", "Accordion"];

for (const p of allPages) {
  const raw = fs.readFileSync(pageFile(p), "utf8");
  if (!/^---\n(?:[\s\S]*?\n)?title:/.test(raw)) err(`${p}: missing frontmatter title`);
  const prose = stripCode(raw.replace(/^---[\s\S]*?---/, ""));

  // Internal links in markdown and href attributes.
  const links = [
    ...[...prose.matchAll(/\]\((\/[^)\s]*)\)/g)].map((m) => m[1]),
    ...[...prose.matchAll(/href="(\/[^"]*)"/g)].map((m) => m[1]),
  ];
  for (const l of links) {
    const [target, anchor] = l.split("#");
    const page = target === "/" ? "index" : target.replace(/^\//, "").replace(/\/$/, "");
    if (/\.(svg|png|jpg)$/.test(page)) continue;
    if (!allPages.includes(page)) err(`${p}: broken link ${l}`);
    else if (anchor && !headings[page].has(anchor)) err(`${p}: link ${l} has no matching heading on ${page}`);
  }

  // Component balance.
  for (const c of components) {
    const open = (prose.match(new RegExp(`<${c}(\\s[^>]*)?>`, "g")) || []).length;
    const close = (prose.match(new RegExp(`</${c}>`, "g")) || []).length;
    if (open !== close) err(`${p}: <${c}> opened ${open} times, closed ${close} times`);
  }

  // Bare angle-bracket placeholders in prose break MDX parsing.
  const bare = prose.replace(/<\/?[A-Z][A-Za-z]*(\s[^>]*)?\/?>/g, "").match(/<[a-z][^>\n]*>/g);
  if (bare) err(`${p}: raw HTML/placeholder in prose: ${bare.slice(0, 3).join(", ")}`);
  if (/[^\\]\{[^}]*\}/.test(prose.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/=\{[^}]*\}/g, ""))) {
    err(`${p}: unescaped { } in prose (MDX expression)`);
  }
}

if (errors.length) {
  console.error(`Validation failed with ${errors.length} problem(s):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
console.log(`OK: ${navPages.length} pages in navigation, ${allPages.length} .mdx files, all internal links resolve.`);
