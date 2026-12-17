// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useEffect, useState } from 'react';

export type ResolvedTheme = 'light' | 'dark';

function resolve(): ResolvedTheme {
  const attr = document.documentElement.getAttribute('data-theme');
  if (attr === 'light' || attr === 'dark') return attr;
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

/**
 * The theme actually on screen: the ThemeToggle's explicit choice
 * (html[data-theme]) or, in auto mode, the OS preference. Starts as 'dark'
 * on the server and the first client render, then syncs in an effect, so
 * hydration always matches.
 */
export function useResolvedTheme(): ResolvedTheme {
  const [theme, setTheme] = useState<ResolvedTheme>('dark');
  useEffect(() => {
    const update = () => setTheme(resolve());
    update();
    const media = window.matchMedia('(prefers-color-scheme: light)');
    media.addEventListener('change', update);
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => {
      media.removeEventListener('change', update);
      observer.disconnect();
    };
  }, []);
  return theme;
}
