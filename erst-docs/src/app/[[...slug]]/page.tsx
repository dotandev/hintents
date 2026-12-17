// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { allPages, navigation, REPO_EDIT_BASE } from '@/lib/content';
import { compilePage } from '@/lib/mdx';
import { Icon } from '@/components/Icon';
import Toc from '@/components/Toc';
import styles from '@/components/chrome.module.css';

type Params = { slug?: string[] };

export const dynamicParams = false;

export function generateStaticParams(): Params[] {
  return allPages().map((p) => ({ slug: p.slug === 'index' ? [] : p.slug.split('/') }));
}

function resolve(params: Params) {
  const slug = params.slug?.length ? params.slug.join('/') : 'index';
  const pages = allPages();
  const index = pages.findIndex((p) => p.slug === slug);
  if (index < 0) return null;
  return { slug, page: pages[index], prev: pages[index - 1], next: pages[index + 1] };
}

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const found = resolve(await params);
  if (!found) return {};
  const { frontmatter } = await compilePage(found.slug);
  return {
    title: found.slug === 'index' ? { absolute: `${frontmatter.title} · Erstt docs` } : frontmatter.title,
    description: frontmatter.description,
    alternates: { canonical: found.page.href },
    openGraph: {
      title: `${frontmatter.title} · Erstt docs`,
      description: frontmatter.description,
      url: found.page.href,
      siteName: 'Erstt docs',
      type: 'article',
    },
  };
}

export default async function DocPage({ params }: { params: Promise<Params> }) {
  const found = resolve(await params);
  if (!found) notFound();
  const { slug, prev, next } = found;
  const { frontmatter, toc, content } = await compilePage(slug);
  const group = navigation()
    .flatMap((t) => t.groups)
    .find((g) => g.pages.some((p) => p.slug === slug))?.group;

  return (
    <>
      <main className={styles.main} id="content">
        <article>
          <header>
            {group && <p className={styles.breadcrumb}>{group}</p>}
            <h1 className={styles.title}>{frontmatter.title}</h1>
            {frontmatter.description && <p className={styles.lede}>{frontmatter.description}</p>}
          </header>
          <div className="prose">{content}</div>
        </article>
        <footer className={styles.pageFooter}>
          <a href={`${REPO_EDIT_BASE}/${slug}.mdx`} className={styles.editLink}>
            <Icon icon="edit" size={14} />
            Edit this page on GitHub
          </a>
          {(prev || next) && (
            <nav className={styles.pager} aria-label="Previous and next pages">
              {prev && (
                <Link href={prev.href} className={styles.pagerLink} rel="prev">
                  <span className={styles.pagerLabel}>
                    <Icon icon="arrow-left" size={12} /> Previous
                  </span>
                  <span className={styles.pagerTitle}>{prev.title}</span>
                </Link>
              )}
              {next && (
                <Link href={next.href} className={`${styles.pagerLink} ${styles.pagerNext}`} rel="next">
                  <span className={styles.pagerLabel}>
                    Next <Icon icon="arrow-right" size={12} />
                  </span>
                  <span className={styles.pagerTitle}>{next.title}</span>
                </Link>
              )}
            </nav>
          )}
        </footer>
      </main>
      <div className={styles.tocCol}>
        <Toc items={toc} />
      </div>
    </>
  );
}
