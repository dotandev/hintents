// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Icon } from './Icon';
import { useNav } from './NavState';
import { SITE_LINKS, GITHUB_URL } from './links';
import type { NavTab } from '@/lib/content';
import styles from './chrome.module.css';

const norm = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p);

// Long groups start collapsed unless they hold the current page.
const COLLAPSE_OVER = 20;

export default function Sidebar({ tabs }: { tabs: NavTab[] }) {
  const pathname = norm(usePathname() || '/');
  const { open, setOpen } = useNav();
  const navRef = useRef<HTMLElement>(null);

  const initial: Record<string, boolean> = {};
  for (const t of tabs) {
    for (const g of t.groups) {
      const hasActive = g.pages.some((p) => norm(p.href) === pathname);
      initial[`${t.tab}/${g.group}`] = g.pages.length > COLLAPSE_OVER && !hasActive;
    }
  }
  const [collapsed, setCollapsed] = useState(initial);

  // Expand the group holding the current page after client navigation.
  useEffect(() => {
    setCollapsed((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const t of tabs) {
        for (const g of t.groups) {
          const key = `${t.tab}/${g.group}`;
          if (next[key] && g.pages.some((p) => norm(p.href) === pathname)) {
            next[key] = false;
            changed = true;
          }
        }
      }
      return changed ? next : prev;
    });
  }, [pathname, tabs]);

  // Keep the active link in view inside the sidebar's own scroll area.
  useEffect(() => {
    const el = navRef.current?.querySelector<HTMLElement>('[aria-current="page"]');
    if (el && navRef.current) {
      const box = navRef.current.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      if (r.top < box.top || r.bottom > box.bottom) el.scrollIntoView({ block: 'center' });
    }
  }, [pathname]);

  return (
    <>
      <div
        className={styles.backdrop}
        data-open={open || undefined}
        onClick={() => setOpen(false)}
        aria-hidden="true"
      />
      <aside id="docs-sidebar" className={styles.sidebar} data-open={open || undefined} ref={navRef}>
        <nav aria-label="Documentation">
          {tabs.map((t) => (
            <div key={t.tab} className={styles.navTab}>
              <p className={styles.navTabLabel}>{t.tab}</p>
              {t.groups.map((g) => {
                const key = `${t.tab}/${g.group}`;
                const isCollapsed = collapsed[key];
                const listId = `nav-${key.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`;
                return (
                  <div key={key} className={styles.navGroup}>
                    <button
                      type="button"
                      className={styles.navGroupButton}
                      aria-expanded={!isCollapsed}
                      aria-controls={listId}
                      onClick={() => setCollapsed((c) => ({ ...c, [key]: !c[key] }))}
                    >
                      <span>{g.group}</span>
                      <Icon icon="chevron" size={13} className={styles.navChevron} />
                    </button>
                    <ul id={listId} className={styles.navList} hidden={isCollapsed}>
                      {g.pages.map((p) => {
                        const active = norm(p.href) === pathname;
                        return (
                          <li key={p.slug}>
                            <Link
                              href={p.href}
                              className={styles.navLink}
                              aria-current={active ? 'page' : undefined}
                              onClick={() => setOpen(false)}
                            >
                              {p.title}
                            </Link>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                );
              })}
            </div>
          ))}
        </nav>
        <div className={styles.drawerLinks}>
          {SITE_LINKS.map((l) => (
            <a key={l.label} href={l.href} className={styles.drawerLink}>
              {l.label}
            </a>
          ))}
          <a href={GITHUB_URL} className={styles.drawerLink}>
            GitHub
          </a>
        </div>
      </aside>
    </>
  );
}
