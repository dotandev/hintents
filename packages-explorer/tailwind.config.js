// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./src/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      // Every colour is a CSS variable from globals.css, so light and dark
      // themes switch without Tailwind's dark: variant.
      colors: {
        bg: {
          DEFAULT: 'var(--bg)',
          elevated: 'var(--bg-elevated)',
        },
        surface: {
          DEFAULT: 'var(--surface)',
          hover: 'var(--surface-hover)',
        },
        line: {
          DEFAULT: 'var(--border)',
          strong: 'var(--border-strong)',
        },
        fg: {
          DEFAULT: 'var(--text)',
          secondary: 'var(--text-secondary)',
          muted: 'var(--text-muted)',
        },
        accent: {
          DEFAULT: 'var(--accent)',
          strong: 'var(--accent-strong)',
          dim: 'var(--accent-dim)',
          fg: 'var(--accent-foreground)',
        },
        ok: { DEFAULT: 'var(--success)', dim: 'var(--success-dim)' },
        warn: { DEFAULT: 'var(--warning)', dim: 'var(--warning-dim)' },
        err: { DEFAULT: 'var(--error)', dim: 'var(--error-dim)' },
        info: { DEFAULT: 'var(--info)', dim: 'var(--info-dim)' },
        syntax: {
          type: 'var(--syntax-type)',
          keyword: 'var(--syntax-keyword)',
        },
      },
      fontFamily: {
        sans: ['var(--font-sans)', 'Inter Tight', 'sans-serif'],
        mono: ['var(--font-mono)', 'JetBrains Mono', 'monospace'],
      },
      boxShadow: {
        panel: 'var(--shadow-panel)',
      },
    },
  },
  plugins: [],
}
