// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Every page is pre-rendered to static HTML in out/, so the site can be
  // served from Vercel or any static host.
  output: 'export',
  // Emit guides/foo/index.html rather than guides/foo.html so plain static
  // servers (nginx, S3, GitHub Pages) resolve clean URLs without rewrites.
  trailingSlash: true,
  images: { unoptimized: true },
  // This app lives inside a monorepo with several sibling lockfiles. Pin the
  // Turbopack root to this folder so it does not guess the wrong tree.
  turbopack: {
    root: __dirname,
  },
};

module.exports = nextConfig;
