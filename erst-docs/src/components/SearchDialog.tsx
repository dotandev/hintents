// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Icon } from './Icon';
import styles from './search.module.css';

// Search runs entirely in the browser over /search-index.json, which is
// generated at build time (see app/search-index.json/route.ts).

export type SearchDoc = {
  u: string; // href
  t: string; // title
  g: string; // group
  d: string; // description
  h: { id: string; text: string }[]; // headings
  x: string; // plain text
};

type Result = { doc: SearchDoc; score: number; heading?: { id: string; text: string }; snippet: string };

let indexPromise: Promise<SearchDoc[]> | null = null;
function loadIndex(): Promise<SearchDoc[]> {
  if (!indexPromise) {
    indexPromise = fetch('/search-index.json')
      .then((r) => {
        if (!r.ok) throw new Error(`search index: HTTP ${r.status}`);
        return r.json() as Promise<SearchDoc[]>;
      })
      .catch((e) => {
        indexPromise = null;
        throw e;
      });
  }
  return indexPromise;
}

function snippetAround(text: string, token: string): string {
  const i = text.toLowerCase().indexOf(token);
  if (i < 0) return text.slice(0, 140);
  const start = Math.max(0, i - 50);
  const end = Math.min(text.length, i + 110);
  return `${start > 0 ? '... ' : ''}${text.slice(start, end).trim()}${end < text.length ? ' ...' : ''}`;
}

function search(docs: SearchDoc[], query: string): Result[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const tokens = q.split(/\s+/).filter(Boolean);
  const out: Result[] = [];

  for (const doc of docs) {
    const title = doc.t.toLowerCase();
    const desc = doc.d.toLowerCase();
    const text = doc.x.toLowerCase();
    let score = 0;
    let matchedAll = true;
    let heading: Result['heading'];
    let headingHits = 0;

    for (const tok of tokens) {
      let s = 0;
      if (title.includes(tok)) s += title.startsWith(tok) || title.includes(` ${tok}`) ? 12 : 8;
      if (desc.includes(tok)) s += 3;
      for (const h of doc.h) {
        if (h.text.toLowerCase().includes(tok)) {
          s += 4;
          break;
        }
      }
      if (text.includes(tok)) {
        let count = 0;
        let from = 0;
        while (count < 6) {
          const at = text.indexOf(tok, from);
          if (at < 0) break;
          count++;
          from = at + tok.length;
        }
        s += 1 + count * 0.3;
      }
      if (s === 0) {
        matchedAll = false;
        break;
      }
      score += s;
    }
    if (!matchedAll) continue;
    if (title === q) score += 30;
    else if (title.includes(q)) score += 12;

    for (const h of doc.h) {
      const ht = h.text.toLowerCase();
      const hits = tokens.filter((t) => ht.includes(t)).length;
      if (hits > headingHits) {
        headingHits = hits;
        heading = h;
      }
    }
    if (heading && tokens.every((t) => title.includes(t))) heading = undefined;

    const firstInText = tokens.find((t) => text.includes(t)) ?? tokens[0];
    out.push({
      doc,
      score,
      heading,
      snippet: doc.d && tokens.some((t) => desc.includes(t)) && !heading ? doc.d : snippetAround(doc.x, firstInText),
    });
  }

  return out.sort((a, b) => b.score - a.score).slice(0, 12);
}

function Highlight({ text, tokens }: { text: string; tokens: string[] }) {
  if (tokens.length === 0) return <>{text}</>;
  const escaped = tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const parts = text.split(new RegExp(`(${escaped.join('|')})`, 'gi'));
  return (
    <>
      {parts.map((p, i) => (i % 2 === 1 ? <mark key={i}>{p}</mark> : <React.Fragment key={i}>{p}</React.Fragment>))}
    </>
  );
}

export default function SearchDialog() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [docs, setDocs] = useState<SearchDoc[] | null>(null);
  const [error, setError] = useState(false);
  const [active, setActive] = useState(0);
  const [shortcut, setShortcut] = useState('Ctrl K');
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)) setShortcut('⌘K');
  }, []);

  const openDialog = useCallback(() => {
    setOpen(true);
    setError(false);
    loadIndex()
      .then(setDocs)
      .catch(() => setError(true));
  }, []);

  const close = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (open) close();
        else openDialog();
      } else if (e.key === '/' && !open) {
        const t = e.target as HTMLElement | null;
        if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
        e.preventDefault();
        openDialog();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, openDialog, close]);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    inputRef.current?.select();
    document.documentElement.style.overflow = 'hidden';
    return () => {
      document.documentElement.style.overflow = '';
    };
  }, [open]);

  const results = useMemo(() => (docs ? search(docs, query) : []), [docs, query]);
  const tokens = useMemo(() => query.trim().toLowerCase().split(/\s+/).filter(Boolean), [query]);

  useEffect(() => setActive(0), [query]);

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const hrefFor = (r: Result) => (r.heading ? `${r.doc.u}#${r.heading.id}` : r.doc.u);

  const go = (r: Result) => {
    setOpen(false);
    setQuery('');
    router.push(hrefFor(r));
  };

  const onInputKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, results.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === 'Enter' && results[active]) {
      e.preventDefault();
      go(results[active]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={styles.trigger}
        onClick={openDialog}
        aria-label="Search docs"
        aria-haspopup="dialog"
      >
        <Icon icon="search" size={14} />
        <span className={styles.triggerLabel}>Search docs</span>
        <kbd className={styles.kbd}>{shortcut}</kbd>
      </button>

      {open && (
        <div className={styles.overlay} onMouseDown={(e) => e.target === e.currentTarget && close()}>
          <div className={styles.dialog} role="dialog" aria-modal="true" aria-label="Search documentation">
            <div className={styles.inputRow}>
              <Icon icon="search" size={16} className={styles.inputIcon} />
              <input
                ref={inputRef}
                className={styles.input}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={onInputKey}
                placeholder="Search commands, guides, flags"
                aria-label="Search"
                role="combobox"
                aria-expanded={results.length > 0}
                aria-controls="search-results"
                aria-activedescendant={results[active] ? `search-result-${active}` : undefined}
                autoComplete="off"
                spellCheck={false}
              />
              <button type="button" className={styles.esc} onClick={close} aria-label="Close search">
                Esc
              </button>
            </div>

            <div className={styles.body}>
              {error && <p className={styles.empty}>The search index failed to load.</p>}
              {!error && !docs && <p className={styles.empty}>Loading the index...</p>}
              {!error && docs && query.trim() === '' && (
                <p className={styles.empty}>Type to search {docs.length} pages. Use the arrow keys and Enter to open a result.</p>
              )}
              {!error && docs && query.trim() !== '' && results.length === 0 && (
                <p className={styles.empty}>No results for &ldquo;{query.trim()}&rdquo;.</p>
              )}
              {results.length > 0 && (
                <ul ref={listRef} id="search-results" role="listbox" className={styles.results}>
                  {results.map((r, i) => (
                    <li
                      key={hrefFor(r)}
                      id={`search-result-${i}`}
                      role="option"
                      aria-selected={i === active}
                      className={styles.result}
                      onMouseMove={() => setActive(i)}
                      onClick={() => go(r)}
                    >
                      <span className={styles.resultGroup}>{r.doc.g}</span>
                      <span className={styles.resultTitle}>
                        <Highlight text={r.doc.t} tokens={tokens} />
                        {r.heading && (
                          <span className={styles.resultHeading}>
                            <Icon icon="hash" size={12} /> <Highlight text={r.heading.text} tokens={tokens} />
                          </span>
                        )}
                      </span>
                      <span className={styles.resultSnippet}>
                        <Highlight text={r.snippet} tokens={tokens} />
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
