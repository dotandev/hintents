// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import { formatAmount, shortAddress, type AssetDelta, type AuthGrant, type Finding, type InvocationNode, type TransactionAnalysis, type Verdict } from '@erstt/core';
import type { EngineReplay } from '@erstt/client';
import { useState, type ReactNode } from 'react';

const xlm = (stroops: string | null) => (stroops === null ? null : `${formatAmount(stroops, 7)} XLM`);

export interface TransactionViewProps {
  analysis: TransactionAnalysis;
  /** A full replay from the engine API, shown in the developer details. */
  replay?: EngineReplay | null;
  /** Hide the developer details section. */
  hideDeveloperDetails?: boolean;
}

/**
 * Renders an analysis for the person signing or reading it: the outcome and
 * next step first, then findings, what moves, steps, approvals, fees, and
 * developer details last. Style with @erstt/react/styles.css.
 */
export function TransactionView({ analysis, replay, hideDeveloperDetails }: TransactionViewProps) {
  const preview = analysis.source !== 'result';
  const unknown = analysis.outcome.kind === 'unknown';
  const failed = analysis.outcome.kind === 'failure';
  const cause = analysis.outcome.kind === 'failure' ? analysis.outcome.cause : null;

  return (
    <div className="erst-stack">
      <section className="erst-outcome" data-state={unknown ? 'neutral' : failed ? 'bad' : 'ok'} aria-live="polite">
        <p className="erst-status">
          <span className="erst-dot" aria-hidden="true" />
          {unknown ? 'Not simulated' : preview ? (failed ? 'Would fail' : 'Would succeed') : failed ? 'Failed' : 'Succeeded'}
        </p>
        {analysis.outcome.kind === 'unknown' ? (
          <>
            <h2 className="erst-title">Here is what this transaction does.</h2>
            <p className="erst-message">{analysis.outcome.reason}</p>
          </>
        ) : cause ? (
          <>
            <h2 className="erst-title">{cause.title}</h2>
            <p className="erst-message">{cause.message}</p>
            <p className="erst-action">
              <strong>What to do:</strong> {cause.action}
            </p>
            {preview && <p className="erst-note">Nothing has been submitted, and no fee has been charged.</p>}
          </>
        ) : (
          <h2 className="erst-title">{preview ? 'This transaction should go through.' : 'This transaction went through.'}</h2>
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
          <ul className="erst-list">
            {analysis.approvals.map((a, i) => (
              <li key={i} className="erst-warn-text">
                <span className="erst-mono">{shortAddress(a.spender)}</span> may spend up to{' '}
                <strong>
                  {a.display ?? a.amount} {a.asset.code}
                </strong>{' '}
                from <span className="erst-mono">{shortAddress(a.owner)}</span>
                {a.liveUntilLedger ? ` until ledger ${a.liveUntilLedger.toLocaleString()}` : ''}.
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="Steps">
        <ol className="erst-ops">
          {analysis.operations.map((op) => (
            <li key={op.index} data-failed={cause?.operationIndex === op.index || undefined}>
              <span>{op.summary}</span>
              {cause?.operationIndex === op.index && <span className="erst-badge">failed here</span>}
            </li>
          ))}
        </ol>
      </Section>

      {analysis.authorizations.length > 0 && (
        <Section title={preview ? 'Who must approve' : 'Who approved'}>
          <ul className="erst-list">
            {analysis.authorizations.map((g, i) => (
              <Auth key={i} grant={g} />
            ))}
          </ul>
        </Section>
      )}

      <Section title="Fees">
        <dl className="erst-fees">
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
              <dd className="erst-mono">{shortAddress(analysis.fees.payer)}</dd>
            </>
          )}
        </dl>
        {failed && !preview && <p className="erst-note">A failed transaction still pays its fee.</p>}
      </Section>

      {!hideDeveloperDetails && <DeveloperDetails analysis={analysis} replay={replay} />}
    </div>
  );
}

const VERDICT_TEXT: Record<Verdict, string> = {
  block: 'Do not sign this transaction.',
  confirm: 'Read these before you sign.',
  proceed: 'Nothing here needs your attention, but it is worth a glance.',
};

/** The rules engine's findings, most severe first, with evidence and actions. */
export function Findings({ findings, verdict }: { findings: Finding[]; verdict?: Verdict }) {
  return (
    <section className="erst-section" data-verdict={verdict}>
      <h3 className="erst-section-title">Before you sign</h3>
      {verdict && <p className="erst-verdict">{VERDICT_TEXT[verdict]}</p>}
      <ul className="erst-findings">
        {findings.map((f, i) => (
          <li key={`${f.rule}-${i}`} data-severity={f.severity}>
            <p className="erst-finding-title">
              <span className="erst-sev">{f.severity === 'danger' ? 'Danger' : f.severity === 'warn' ? 'Check' : 'Note'}</span>
              {f.title}
            </p>
            <p className="erst-finding-detail">{f.detail}</p>
            {f.action && <p className="erst-finding-action">{f.action}</p>}
            {f.evidence.length > 0 && (
              <details className="erst-evidence">
                <summary>Evidence</summary>
                <dl className="erst-kv">
                  {f.evidence.map((e, j) => (
                    <div key={j} style={{ display: 'contents' }}>
                      <dt>{e.label}</dt>
                      <dd className="erst-mono">{e.value}</dd>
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

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="erst-section">
      <h3 className="erst-section-title">{title}</h3>
      {children}
    </section>
  );
}

function Effects({ effects, failed, preview }: { effects: AssetDelta[]; failed: boolean; preview: boolean }) {
  if (effects.length === 0) {
    return (
      <p className="erst-empty">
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
    <ul className="erst-accounts">
      {[...byAccount].map(([account, deltas]) => (
        <li key={account}>
          <span className="erst-account" title={account}>
            {account.startsWith('C') ? 'Contract ' : ''}
            <span className="erst-mono">{shortAddress(account)}</span>
          </span>
          <span className="erst-deltas">
            {deltas.map((d) => {
              const negative = d.amount.startsWith('-');
              const shown = d.display ?? d.amount;
              return (
                <span key={d.asset.id} className={negative ? 'erst-out' : 'erst-in'}>
                  {negative ? '−' : '+'}
                  {shown.replace(/^-/, '')} {d.asset.code}
                  {d.display === null && <span className="erst-unit"> (raw units)</span>}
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
  return (
    <li>
      <span className="erst-mono">{shortAddress(grant.signer)}</span>
      {grant.credentials === 'source_account' ? ' (by signing the transaction)' : ''} approves <strong>{call(grant.root)}</strong>
      {grant.callCount > 1 && (
        <span className={grant.callCount > 3 ? 'erst-warn-text' : undefined}>
          {' '}
          and {grant.callCount - 1} more call{grant.callCount > 2 ? 's' : ''} it makes
        </span>
      )}
      {grant.expirationLedger ? <span className="erst-muted"> · valid until ledger {grant.expirationLedger.toLocaleString()}</span> : null}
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
    <details className="erst-dev">
      <summary>Developer details</summary>
      <div className="erst-dev-body">
        {cause && (
          <dl className="erst-kv">
            <dt>Cause</dt>
            <dd className="erst-mono">{cause.code}</dd>
            <dt>Result</dt>
            <dd className="erst-mono">{cause.resultCodes.join(' / ')}</dd>
            <dt>Detail</dt>
            <dd className="erst-mono">{cause.developer}</dd>
            {cause.callSite && (
              <>
                <dt>Failed in</dt>
                <dd className="erst-mono">
                  {cause.callSite.contractId}
                  {cause.callSite.function ? `.${cause.callSite.function}` : ''}
                </dd>
              </>
            )}
            {cause.contractError && (
              <>
                <dt>Contract error</dt>
                <dd className="erst-mono">
                  #{cause.contractError.code}
                  {cause.contractError.name ? ` ${cause.contractError.name}` : ' (name not published in the contract spec)'}
                </dd>
              </>
            )}
          </dl>
        )}
        {analysis.returnValue && <p className="erst-mono">Returned: {analysis.returnValue}</p>}
        {replay && (
          <div>
            <p>
              <strong>Full replay</strong> in the Stellar host:{' '}
              {replay.faithful ? 'reproduced the network result.' : 'did not reproduce the network result; treat it with care.'}
              {replay.cached ? ' (cached)' : ''}
            </p>
            {replay.error && <pre className="erst-pre">{replay.error}</pre>}
          </div>
        )}
        <div className="erst-row">
          <button
            type="button"
            className="erst-ghost"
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
            <code className="erst-muted">
              erst debug {analysis.hash.slice(0, 8)}… --network {analysis.network}
            </code>
          )}
        </div>
      </div>
    </details>
  );
}
