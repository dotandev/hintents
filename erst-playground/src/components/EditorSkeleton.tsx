// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import styles from './CodeEditor.module.css';

const WIDTHS = [38, 62, 0, 22, 30, 0, 26, 18, 54, 70, 46, 64, 12, 8, 4];

/** Placeholder shown while Monaco loads; the gutter matches the real editor's. */
export default function EditorSkeleton() {
  return (
    <div className={styles.skeleton} aria-hidden="true">
      {WIDTHS.map((w, i) => (
        <div key={i} className={styles.skelLine}>
          <span className={styles.skelGutter}>{i + 1}</span>
          {w > 0 && <span className={styles.skelBar} style={{ width: `${w}%` }} />}
        </div>
      ))}
    </div>
  );
}
