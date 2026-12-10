// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import type React from 'react';

/**
 * Pointer handler that writes the cursor position into --mx / --my on the
 * element, for the .spotlight radial highlight in globals.css. Writes CSS
 * variables only, so React never re-renders while the pointer moves.
 */
export function trackSpotlight(e: React.PointerEvent<HTMLElement>) {
  if (e.pointerType !== 'mouse') return;
  const el = e.currentTarget;
  const r = el.getBoundingClientRect();
  el.style.setProperty('--mx', `${e.clientX - r.left}px`);
  el.style.setProperty('--my', `${e.clientY - r.top}px`);
}
