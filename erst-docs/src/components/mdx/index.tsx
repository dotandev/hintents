// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// Server-rendered equivalents of the Mintlify components used in docs-site.
// Only the interactive pieces (tab switching, copy buttons) live in client.tsx.

import React from 'react';
import Link from 'next/link';
import { Icon } from '../Icon';
import { CopyButton, TabbedPanels } from './client';
import styles from './mdx.module.css';

type Children = { children?: React.ReactNode };

function elements(children: React.ReactNode): React.ReactElement<Record<string, unknown>>[] {
  return React.Children.toArray(children).filter(React.isValidElement) as React.ReactElement<Record<string, unknown>>[];
}

export function normalizeHref(href: string): string {
  if (!href.startsWith('/') || href.startsWith('//')) return href;
  const [pathPart, hash] = href.split('#');
  let p = pathPart;
  if (p !== '/' && !p.endsWith('/') && !/\.[a-z0-9]+$/i.test(p)) p = `${p}/`;
  return hash !== undefined ? `${p}#${hash}` : p;
}

function A({ href = '', children, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement>) {
  if (href.startsWith('/') && !href.startsWith('//')) {
    return (
      <Link href={normalizeHref(href)} {...rest}>
        {children}
      </Link>
    );
  }
  if (href.startsWith('#')) return <a href={href} {...rest}>{children}</a>;
  return (
    <a href={href} target="_blank" rel="noreferrer" {...rest}>
      {children}
    </a>
  );
}

// ---------- Code ----------

type PreProps = React.HTMLAttributes<HTMLPreElement> & {
  'data-title'?: string;
  'data-lang'?: string;
  'data-code'?: string;
  'data-in-group'?: boolean;
};

function Pre({ children, className, ...props }: PreProps) {
  const title = props['data-title'];
  const lang = props['data-lang'];
  const code = props['data-code'] ?? '';
  const inGroup = props['data-in-group'];
  const label = title || (lang && lang !== 'text' ? lang : '');
  return (
    <div className={`${styles.code} ${inGroup ? styles.codeInGroup : ''}`}>
      {!inGroup && (
        <div className={styles.codeHeader}>
          <span className={title ? styles.codeTitle : styles.codeLang}>{label}</span>
          <CopyButton code={code} />
        </div>
      )}
      {inGroup && (
        <div className={styles.codeFloatingCopy}>
          <CopyButton code={code} />
        </div>
      )}
      <pre className={`${className ?? ''} ${styles.pre}`} tabIndex={0}>
        {children}
      </pre>
    </div>
  );
}

function CodeGroup({ children }: Children) {
  const blocks = elements(children);
  const labels = blocks.map(
    (b, i) => (b.props['data-title'] as string) || (b.props['data-lang'] as string) || `Tab ${i + 1}`,
  );
  return (
    <TabbedPanels labels={labels} variant="code">
      {blocks.map((b, i) => React.cloneElement(b, { key: i, 'data-in-group': true }))}
    </TabbedPanels>
  );
}

// ---------- Tabs ----------

function Tab({ children }: Children & { title?: string }) {
  return <>{children}</>;
}

function Tabs({ children }: Children) {
  const tabs = elements(children);
  const labels = tabs.map((t, i) => (t.props.title as string) || `Tab ${i + 1}`);
  return <TabbedPanels labels={labels}>{tabs}</TabbedPanels>;
}

// ---------- Callouts ----------

type CalloutKind = 'note' | 'info' | 'warning' | 'tip' | 'check' | 'danger';
const CALLOUT_ICON: Record<CalloutKind, string> = {
  note: 'info',
  info: 'info',
  warning: 'warning',
  tip: 'tip',
  check: 'check',
  danger: 'danger',
};
const CALLOUT_LABEL: Record<CalloutKind, string> = {
  note: 'Note',
  info: 'Info',
  warning: 'Warning',
  tip: 'Tip',
  check: 'Check',
  danger: 'Danger',
};

function callout(kind: CalloutKind) {
  function Callout({ children, title }: Children & { title?: string }) {
    return (
      <aside className={`${styles.callout} ${styles[`callout_${kind}`]}`} aria-label={title || CALLOUT_LABEL[kind]}>
        <Icon icon={CALLOUT_ICON[kind]} size={16} className={styles.calloutIcon} />
        <div className={styles.calloutBody}>
          {title && <p className={styles.calloutTitle}>{title}</p>}
          {children}
        </div>
      </aside>
    );
  }
  Callout.displayName = CALLOUT_LABEL[kind];
  return Callout;
}

// ---------- Steps ----------

function Steps({ children }: Children) {
  return <ol className={styles.steps}>{children}</ol>;
}

function Step({ title, children }: Children & { title?: string }) {
  return (
    <li className={styles.step}>
      {title && <p className={styles.stepTitle}>{title}</p>}
      <div className={styles.stepBody}>{children}</div>
    </li>
  );
}

// ---------- Cards ----------

function CardGroup({ cols = 2, children }: Children & { cols?: number }) {
  return (
    <div className={styles.cardGroup} style={{ '--cols': cols } as React.CSSProperties}>
      {children}
    </div>
  );
}

function Card({ title, icon, href, children }: Children & { title?: string; icon?: string; href?: string }) {
  const inner = (
    <>
      {icon && (
        <span className={styles.cardIcon}>
          <Icon icon={icon} size={18} />
        </span>
      )}
      {title && <span className={styles.cardTitle}>{title}</span>}
      {children && <div className={styles.cardBody}>{children}</div>}
    </>
  );
  if (!href) return <div className={styles.card}>{inner}</div>;
  if (href.startsWith('/')) {
    return (
      <Link href={normalizeHref(href)} className={`${styles.card} ${styles.cardLink}`}>
        {inner}
      </Link>
    );
  }
  return (
    <a href={href} className={`${styles.card} ${styles.cardLink}`} target="_blank" rel="noreferrer">
      {inner}
    </a>
  );
}

// ---------- Accordions ----------

function AccordionGroup({ children }: Children) {
  return <div className={styles.accordionGroup}>{children}</div>;
}

function Accordion({ title, children, defaultOpen }: Children & { title?: string; defaultOpen?: boolean }) {
  return (
    <details className={styles.accordion} open={defaultOpen}>
      <summary className={styles.accordionSummary}>
        <Icon icon="chevron" size={14} className={styles.accordionChevron} />
        <span>{title}</span>
      </summary>
      <div className={styles.accordionBody}>{children}</div>
    </details>
  );
}

function Expandable({ title = 'properties', children }: Children & { title?: string }) {
  return (
    <details className={`${styles.accordion} ${styles.expandable}`}>
      <summary className={styles.accordionSummary}>
        <Icon icon="chevron" size={14} className={styles.accordionChevron} />
        <span>Show {title}</span>
      </summary>
      <div className={styles.accordionBody}>{children}</div>
    </details>
  );
}

// ---------- API fields ----------

function Field({
  name,
  type,
  required,
  defaultValue,
  children,
}: Children & { name?: string; type?: string; required?: boolean; defaultValue?: string }) {
  return (
    <div className={styles.field}>
      <div className={styles.fieldHead}>
        {name && <code className={styles.fieldName}>{name}</code>}
        {type && <span className={styles.fieldType}>{type}</span>}
        {required && <span className={styles.fieldRequired}>required</span>}
        {defaultValue !== undefined && <span className={styles.fieldType}>default: {String(defaultValue)}</span>}
      </div>
      {children && <div className={styles.fieldBody}>{children}</div>}
    </div>
  );
}

function ParamField(props: Children & Record<string, unknown>) {
  const name = (props.path ?? props.query ?? props.body ?? props.header ?? props.name) as string | undefined;
  return (
    <Field name={name} type={props.type as string} required={Boolean(props.required)} defaultValue={props.default as string}>
      {props.children}
    </Field>
  );
}

function ResponseField(props: Children & Record<string, unknown>) {
  return (
    <Field name={props.name as string} type={props.type as string} required={Boolean(props.required)} defaultValue={props.default as string}>
      {props.children}
    </Field>
  );
}

// ---------- Misc ----------

function Frame({ caption, children }: Children & { caption?: string }) {
  return (
    <figure className={styles.frame}>
      {children}
      {caption && <figcaption className={styles.frameCaption}>{caption}</figcaption>}
    </figure>
  );
}

function MdxIcon({ icon, size = 16 }: { icon: string; size?: number }) {
  return <Icon icon={icon} size={size} className={styles.inlineIcon} />;
}

function Table(props: React.TableHTMLAttributes<HTMLTableElement>) {
  return (
    <div className={styles.tableWrap}>
      <table {...props} />
    </div>
  );
}

export const mdxComponents = {
  a: A,
  pre: Pre,
  table: Table,
  CodeGroup,
  Tabs,
  Tab,
  Note: callout('note'),
  Info: callout('info'),
  Warning: callout('warning'),
  Tip: callout('tip'),
  Check: callout('check'),
  Danger: callout('danger'),
  Steps,
  Step,
  CardGroup,
  Card,
  AccordionGroup,
  Accordion,
  Expandable,
  ParamField,
  ResponseField,
  Frame,
  Icon: MdxIcon,
};
