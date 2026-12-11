// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import React, { useId } from 'react';

/**
 * Erstt's mark, shared with the docs: a rounded square with three bars, like
 * lines of a trace read top to bottom. The bars are cut out of the square, so
 * the mark takes `currentColor` (the brand accent wherever it is placed) and
 * works on any background.
 */
export default function Logo({ size = 24 }: { size?: number }) {
  const maskId = `erst-logo-mask-${useId()}`;

  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <mask id={maskId}>
        <rect width="20" height="20" rx="5" fill="white" />
        <path d="M6 5h8M6 10h6M6 15h8" stroke="black" strokeWidth="2.2" strokeLinecap="round" />
      </mask>
      <rect width="20" height="20" rx="5" fill="currentColor" mask={`url(#${maskId})`} />
    </svg>
  );
}
