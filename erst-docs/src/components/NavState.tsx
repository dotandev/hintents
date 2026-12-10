// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

'use client';

import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { Icon } from './Icon';
import styles from './chrome.module.css';

// Shares the mobile drawer's open state between the menu button in the top
// bar and the sidebar.
type NavState = { open: boolean; setOpen: (open: boolean) => void };
const NavContext = createContext<NavState>({ open: false, setOpen: () => {} });

export function NavProvider({ children }: { children: React.ReactNode }) {
  const [open, setOpenState] = useState(false);
  const pathname = usePathname();
  const setOpen = useCallback((next: boolean) => setOpenState(next), []);

  useEffect(() => {
    setOpenState(false);
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenState(false);
    };
    document.addEventListener('keydown', onKey);
    document.documentElement.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.documentElement.style.overflow = '';
    };
  }, [open]);

  return <NavContext.Provider value={{ open, setOpen }}>{children}</NavContext.Provider>;
}

export function useNav() {
  return useContext(NavContext);
}

export function MenuButton() {
  const { open, setOpen } = useNav();
  return (
    <button
      type="button"
      className={`${styles.iconButton} ${styles.menuButton}`}
      aria-label={open ? 'Close navigation' : 'Open navigation'}
      aria-expanded={open}
      aria-controls="docs-sidebar"
      onClick={() => setOpen(!open)}
    >
      <Icon icon={open ? 'close' : 'menu'} size={16} />
    </button>
  );
}
