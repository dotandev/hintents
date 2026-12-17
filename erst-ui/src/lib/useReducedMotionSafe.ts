// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useEffect, useState } from 'react';
import { useReducedMotion } from 'motion/react';

/**
 * prefers-reduced-motion, reported only after mount.
 *
 * The server cannot know the visitor's setting, so the first client render
 * must assume motion is allowed or React reports a hydration mismatch. The
 * page is wrapped in <MotionConfig reducedMotion="user">, so Motion itself
 * already skips transform animations for those visitors in the meantime.
 */
export function useReducedMotionSafe(): boolean {
  const prefers = useReducedMotion();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return mounted && !!prefers;
}
