// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import React from 'react';
import { MotionConfig } from 'motion/react';

/**
 * reducedMotion="user" makes every motion component drop transform
 * animations (keeping opacity fades) when the OS asks for reduced motion.
 * Nothing is conditionally rendered, so server and client markup match.
 */
export default function MotionProvider({ children }: { children: React.ReactNode }) {
  return <MotionConfig reducedMotion="user">{children}</MotionConfig>;
}
