// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Menu, X } from 'lucide-react';
import Logo from './icons/Logo';
import ThemeToggle from './ThemeToggle';
import StarButton from './StarButton';

const DOCS_URL = 'https://dotandev-hintents-75.mintlify.app/';

const LINKS = [
  { href: '/', label: 'Look up' },
  { href: '/tx', label: 'Decode a failure' },
  { href: '/diff', label: 'Compare' },
  { href: '/watchlist', label: 'Watchlist' },
  { href: '/publish', label: 'Publish' },
];

export default function SiteNav() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);

  // Close the mobile menu after navigating.
  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  const isActive = (href: string) =>
    href === '/' ? pathname === '/' || pathname.startsWith('/contract') : pathname === href || pathname.startsWith(`${href}/`);

  const linkClass = (href: string) =>
    `transition-colors ${isActive(href) ? 'text-fg' : 'text-fg-secondary hover:text-fg'}`;

  return (
    <nav className="sticky top-0 z-50 w-full border-b border-line bg-[color-mix(in_srgb,var(--bg)_82%,transparent)] backdrop-blur-md">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
        <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight min-w-0">
          <span className="flex text-accent shrink-0">
            <Logo size={20} />
          </span>
          <span className="truncate">Erst explorer</span>
        </Link>

        <div className="hidden lg:flex items-center gap-5 text-sm font-medium">
          {LINKS.map((l) => (
            <Link key={l.href} href={l.href} className={linkClass(l.href)} aria-current={isActive(l.href) ? 'page' : undefined}>
              {l.label}
            </Link>
          ))}
          <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" className="text-fg-secondary hover:text-fg transition-colors">
            Docs
          </a>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <ThemeToggle />
          <span className="hidden sm:flex">
            <StarButton repo="dotandev/hintents" />
          </span>
          <button
            type="button"
            className="lg:hidden flex items-center justify-center w-[2.1rem] h-[2.1rem] rounded-lg border border-line bg-surface text-fg-secondary hover:text-fg"
            aria-expanded={open}
            aria-controls="mobile-menu"
            aria-label={open ? 'Close menu' : 'Open menu'}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? <X size={16} /> : <Menu size={16} />}
          </button>
        </div>
      </div>

      <div
        id="mobile-menu"
        hidden={!open}
        className="lg:hidden border-t border-line bg-bg px-4 py-3"
      >
        <ul className="flex flex-col text-sm font-medium">
          {LINKS.map((l) => (
            <li key={l.href}>
              <Link
                href={l.href}
                className={`block py-2.5 ${linkClass(l.href)}`}
                aria-current={isActive(l.href) ? 'page' : undefined}
              >
                {l.label}
              </Link>
            </li>
          ))}
          <li>
            <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" className="block py-2.5 text-fg-secondary hover:text-fg">
              Docs
            </a>
          </li>
          <li>
            <a
              href="https://github.com/dotandev/hintents"
              target="_blank"
              rel="noopener noreferrer"
              className="block py-2.5 text-fg-secondary hover:text-fg"
            >
              Source on GitHub
            </a>
          </li>
        </ul>
      </div>
    </nav>
  );
}
