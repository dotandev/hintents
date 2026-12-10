// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import React, { useRef } from 'react';
import { motion, useScroll, useTransform } from 'motion/react';
import { useReducedMotionSafe } from '@/lib/useReducedMotionSafe';
import styles from './FooterMark.module.css';

/**
 * The page's closing moment: an outlined "Erst." that fills in, left to right,
 * as the footer scrolls into view. The glass box, filled.
 */
export default function FooterMark() {
  const ref = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotionSafe();
  const { scrollYProgress } = useScroll({ target: ref, offset: ['start end', 'end end'] });
  const clip = useTransform(scrollYProgress, [0.15, 0.95], ['inset(0 100% 0 0)', 'inset(0 0% 0 0)']);
  const y = useTransform(scrollYProgress, [0, 1], ['18%', '0%']);

  return (
    <div ref={ref} className={styles.wrap} aria-hidden="true">
      <motion.div className={styles.stack} style={reduce ? undefined : { y }}>
        <span className={styles.outline}>Erst.</span>
        <motion.span className={styles.fill} style={reduce ? { clipPath: 'none' } : { clipPath: clip }}>
          Erst.
        </motion.span>
      </motion.div>
    </div>
  );
}
