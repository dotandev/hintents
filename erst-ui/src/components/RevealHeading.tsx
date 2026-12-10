// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import React from 'react';
import { motion } from 'motion/react';
import { useReducedMotionSafe } from '@/lib/useReducedMotionSafe';
import { duration, ease } from '@/lib/motion';
import styles from './RevealHeading.module.css';

/**
 * Section heading that slides up from behind a mask the first time it scrolls
 * into view. Used for h2s only, so the page has one consistent reveal instead
 * of a fade on every block.
 */
export default function RevealHeading({ children, className }: { children: React.ReactNode; className?: string }) {
  const reduce = useReducedMotionSafe();
  return (
    <h2 className={`${styles.mask} ${className ?? ''}`}>
      <motion.span
        className={styles.line}
        initial={reduce ? false : { transform: 'translateY(105%)' }}
        whileInView={{ transform: 'translateY(0%)' }}
        viewport={{ once: true, margin: '-10% 0px' }}
        transition={{ duration: duration.slow, ease: ease.out }}
      >
        {children}
      </motion.span>
    </h2>
  );
}
