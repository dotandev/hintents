// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

'use client';

import { formatAmount, shortAddress, type AssetDelta, type AuthGrant, type Finding, type InvocationNode, type TransactionAnalysis } from '@erst/core';
import type { EngineReplay } from '@erst/client';
import { useState } from 'react';
import styles from './AnalysisView.module.css';

const xlm = (stroops: string | null) => (stroops === null ? null : `${formatAmount(stroops, 7)} XLM`);

export default function AnalysisView({ analysis, replay }: { analysis: TransactionAnalysis; replay?: EngineReplay | null }) {
  const preview = analysis.source !== 'result';
  const unknown = analysis.outcome.kind === 'unknown';
  const failed = analysis.outcome.kind === 'failure';
  const cause = analysis.outcome.kind === 'failure' ? analysis.outcome.cause : null;

  return (
    <div className={styles.stack}>
      <section className={styles.outcome} data-state={unknown ? 'neutral' : failed ? 'bad' : 'ok'} aria-live="polite">
        <p className={styles.status}>
          <span className={styles.dot} aria-hidden="true" />
          {unknown ? 'Not simulated' : preview ? (failed ? 'Would fail' : 'Would succeed') : failed ? 'Failed' : 'Succeeded'}
        </p>
        {analysis.outcome.kind === 'unknown' ? (
          <>
            <h2 className={styles.title}>Here is what this transaction does.</h2>
            <p className={styles.message}>{analysis.outcome.reason}</p>
          </>
        ) : cause ? (
          <>
            <h2 className={styles.title}>{cause.title}</h2>
            <p className={styles.message}>{cause.message}</p>
            <p className={styles.action}>
              <strong>What to do:</strong> {cause.action}
            </p>
            {preview && <p className={styles.note}>Nothing has been submitted, and no fee has been charged.</p>}
          </>
        ) : (
          <h2 className={styles.title}>
            {preview ? 'This transaction should go through.' : 'This transaction went through.'}
          </h2>
        )}
      </section>

      {analysis.findings && analysis.findings.length > 0 && <Findings findings={analysis.findings} verdict={analysis.verdict} />}

      {!unknown && (
        <Section title={preview ? 'What would move' : 'What moved'}>
          <Effects effects={analysis.effects} failed={failed} preview={preview} />
        </Section>
      )}

      {analysis.approvals.length > 0 && (
        <Section title="Spending approvals">
          <ul className={styles.list}>
            {analysis.approvals.map((a, i) => (
              <li key={i} className={styles.warnRow}>
                <span className={styles.mono}>{shortAddress(a.spender)}</span> may spend up to{' '}
                <strong>
                  {a.display ?? a.amount} {a.asset.code}
                </strong>{' '}
                from <span className={styles.mono}>{shortAddress(a.owner)}</span>
                {a.liveUntilLedger ? ` until ledger ${a.liveUntilLedger.toLocaleString()}` : ''}.
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="Steps">
        <ol className={styles.ops}>
          {analysis.operations.map((op) => (
            <li key={op.index} data-failed={cause?.operationIndex === op.index || undefined}>
              <span>{op.summary}</span>
              {cause?.operationIndex === op.index && <span className={styles.badge}>failed here</span>}
            </li>
          ))}
        </ol>
      </Section>

      {analysis.authorizations.length > 0 && (
        <Section title={preview ? 'Who must approve' : 'Who approved'}>
          <ul className={styles.list}>
            {analysis.authorizations.map((g, i) => (
              <Auth key={i} grant={g} />
            ))}
          </ul>
        </Section>
      )}

      <Section title="Fees">
        <dl className={styles.fees}>
          {analysis.fees.charged !== null && (
            <>
              <dt>Charged</dt>
              <dd>{xlm(analysis.fees.charged)}</dd>
            </>
          )}
          {analysis.fees.max !== null && (
            <>
              <dt>{preview ? 'At most' : 'Limit'}</dt>
              <dd>{xlm(analysis.fees.max)}</dd>
            </>
          )}
          {analysis.fees.payer && (
            <>
              <dt>Paid by</dt>
              <dd className={styles.mono}>{shortAddress(analysis.fees.payer)}</dd>
            </>
          )}
        </dl>
        {failed && !preview && <p className={styles.note}>A failed transaction still pays its fee.</p>}
      </Section>

      <DeveloperDetails analysis={analysis} replay={replay} />
    </div>
  );
}

const VERDICT_TEXT: Record<string, string> = {
  block: 'Do not sign this transaction.',
  confirm: 'Read these before you sign.',
  proceed: 'Nothing here needs your attention, but it is worth a glance.',
};

function Findings({ findings, verdict }: { findings: Finding[]; verdict?: string }) {
  return (
    <section className={styles.section} data-verdict={verdict}>
      <h3 className={styles.sectionTitle}>Before you sign</h3>
      {verdict && <p className={styles.verdict}>{VERDICT_TEXT[verdict]}</p>}
      <ul className={styles.findings}>
        {findings.map((f, i) => (
          <li key={`${f.rule}-${i}`} data-severity={f.severity}>
            <p className={styles.findingTitle}>
              <span className={styles.sev}>{f.severity === 'danger' ? 'Danger' : f.severity === 'warn' ? 'Check' : 'Note'}</span>
              {f.title}
            </p>
            <p className={styles.findingDetail}>{f.detail}</p>
            {f.action && <p className={styles.findingAction}>{f.action}</p>}
            {f.evidence.length > 0 && (
              <details className={styles.evidence}>
                <summary>Evidence</summary>
                <dl className={styles.kv}>
                  {f.evidence.map((e, j) => (
                    <div key={j} style={{ display: 'contents' }}>
                      <dt>{e.label}</dt>
                      <dd className={styles.mono}>{e.value}</dd>
                    </div>
                  ))}
                </dl>
              </details>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className={styles.section}>
      <h3 className={styles.sectionTitle}>{title}</h3>
      {children}
    </section>
  );
}

function Effects({ effects, failed, preview }: { effects: AssetDelta[]; failed: boolean; preview: boolean }) {
  if (effects.length === 0) {
    return (
      <p className={styles.empty}>
        {failed && preview
          ? 'Nothing would move, because the transaction would fail.'
          : failed
            ? 'Nothing moved: a failed transaction is rolled back, apart from its fee.'
            : preview
              ? 'No assets would move.'
              : 'No assets moved.'}
      </p>
    );
  }
  const byAccount = new Map<string, AssetDelta[]>();
  for (const e of effects) byAccount.set(e.account, [...(byAccount.get(e.account) ?? []), e]);
  return (
    <ul className={styles.accounts}>
      {[...byAccount].map(([account, deltas]) => (
        <li key={account}>
          <span className={styles.account} title={account}>
            {account.startsWith('C') ? 'Contract ' : ''}
            <span className={styles.mono}>{shortAddress(account)}</span>
          </span>
          <span className={styles.deltas}>
            {deltas.map((d) => {
              const negative = d.amount.startsWith('-');
              const shown = d.display ?? d.amount;
              return (
                <span key={d.asset.id} className={negative ? styles.out : styles.in}>
                  {negative ? '−' : '+'}
                  {shown.replace(/^-/, '')} {d.asset.code}
                  {d.display === null && <span className={styles.unit}> (raw units)</span>}
                </span>
              );
            })}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Auth({ grant }: { grant: AuthGrant }) {
  const root = grant.root;
  return (
    <li>
      <span className={styles.mono}>{shortAddress(grant.signer)}</span>
      {grant.credentials === 'source_account' ? ' (by signing the transaction)' : ''} approves{' '}
      <strong>{call(root)}</strong>
      {grant.callCount > 1 && (
        <span className={grant.callCount > 3 ? styles.warnText : undefined}>
          {' '}
          and {grant.callCount - 1} more call{grant.callCount > 2 ? 's' : ''} it makes
        </span>
      )}
      {grant.expirationLedger ? <span className={styles.muted}> · valid until ledger {grant.expirationLedger.toLocaleString()}</span> : null}
    </li>
  );
}

const call = (n: InvocationNode) =>
  n.kind === 'contract_call' ? `${n.function ?? '?'} on ${shortAddress(n.contractId ?? '')}` : n.kind === 'create_contract' ? 'creating a contract' : 'a host function';

function DeveloperDetails({ analysis, replay }: { analysis: TransactionAnalysis; replay?: EngineReplay | null }) {
  const [copied, setCopied] = useState(false);
  const cause = analysis.outcome.kind === 'failure' ? analysis.outcome.cause : null;
  const json = JSON.stringify({ analysis, replay: replay ?? undefined }, null, 2);
  return (
    <details className={styles.dev}>
      <summary>Developer details</summary>
      <div className={styles.devBody}>
        {cause && (
          <dl className={styles.kv}>
            <dt>Cause</dt>
            <dd className={styles.mono}>{cause.code}</dd>
            <dt>Result</dt>
            <dd className={styles.mono}>{cause.resultCodes.join(' / ')}</dd>
            <dt>Detail</dt>
            <dd className={styles.mono}>{cause.developer}</dd>
            {cause.callSite && (
              <>
                <dt>Failed in</dt>
                <dd className={styles.mono}>
                  {cause.callSite.contractId}
                  {cause.callSite.function ? `.${cause.callSite.function}` : ''}
                </dd>
              </>
            )}
            {cause.contractError && (
              <>
                <dt>Contract error</dt>
                <dd className={styles.mono}>
                  #{cause.contractError.code}
                  {cause.contractError.name ? ` ${cause.contractError.name}` : ' (name not published in the contract spec)'}
                </dd>
              </>
            )}
          </dl>
        )}
        {analysis.returnValue && (
          <p className={styles.mono}>Returned: {analysis.returnValue}</p>
        )}
        {replay && (
          <div className={styles.replay}>
            <p>
              <strong>Full replay</strong> in the Stellar host:{' '}
              {replay.faithful ? 'reproduced the network result.' : 'did not reproduce the network result; treat it with care.'}
              {replay.cached ? ' (cached)' : ''}
            </p>
            {replay.error && <pre className={styles.pre}>{replay.error}</pre>}
          </div>
        )}
        <div className={styles.devActions}>
          <button
            type="button"
            className={styles.ghost}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(json);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              } catch {
                setCopied(false);
              }
            }}
          >
            {copied ? 'Copied' : 'Copy analysis JSON'}
          </button>
          {analysis.hash && (
            <code className={styles.muted}>erst debug {analysis.hash.slice(0, 8)}… --network {analysis.network}</code>
          )}
        </div>
      </div>
    </details>
  );
}
