// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { ExternalLink } from 'lucide-react';
import { verifySource, verifyWithRepo, type VerificationResult } from '@/lib/sep55';
import { shorten } from '@/lib/format';
import { Panel } from './SidePanels';
import CommandLine from '../CommandLine';

type State = { status: 'loading' } | { status: 'done'; result: VerificationResult };

const TONE = { verified: 'text-ok', mismatch: 'text-err', 'not-found': 'text-warn', 'no-source-repo': 'text-fg-muted', 'bad-source-repo': 'text-warn', 'rate-limited': 'text-warn', error: 'text-err' } as const;
const WORD = {
  verified: 'verified build',
  mismatch: 'attestation mismatch',
  'not-found': 'no attestation',
  'no-source-repo': 'no source_repo',
  'bad-source-repo': 'unreadable source_repo',
  'rate-limited': 'github rate limit',
  error: 'check failed',
} as const;

export function useVerification(meta: { key: string; val: string }[] | null, hash: string | null, repoOverride?: string) {
  const [state, setState] = useState<State>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const metaKey = meta ? JSON.stringify(meta) : '';
  useEffect(() => {
    if (!hash || !meta) return;
    let cancelled = false;
    setState({ status: 'loading' });
    const homeDomain = meta.find((m) => m.key === 'home_domain')?.val ?? null;
    (repoOverride ? verifyWithRepo(repoOverride, hash, homeDomain) : verifySource(meta, hash)).then(
      (result) => !cancelled && setState({ status: 'done', result }),
    );
    return () => {
      cancelled = true;
    };
    // metaKey stands in for meta so a new array with the same entries does not refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [metaKey, hash, repoOverride, attempt]);
  return { state, retry: () => setAttempt((n) => n + 1) };
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-3 py-1.5 text-[13px]">
      <dt className="text-fg-muted">{label}</dt>
      <dd className="min-w-0 break-words font-mono text-[12px] text-fg">{children}</dd>
    </div>
  );
}

function ExtLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline decoration-dotted underline-offset-2 hover:decoration-solid break-all">
      {children}
      <ExternalLink size={11} className="shrink-0" aria-hidden="true" />
    </a>
  );
}

/** The verification result body, shared by the contract page and the /publish checker. */
export function VerificationBody({
  result,
  wasmHash,
  onRetry,
  showGuideLink = true,
}: {
  result: VerificationResult;
  wasmHash: string;
  onRetry?: () => void;
  showGuideLink?: boolean;
}) {
  const src = result.source;
  const repoUrl = src.owner && src.repo ? `https://github.com/${src.owner}/${src.repo}` : null;
  const guide = showGuideLink && result.state !== 'verified' && (
    <Link href="/publish" className="inline-flex items-center h-8 px-3 rounded-md bg-accent text-accent-fg text-xs font-semibold hover:brightness-110 w-fit">
      Get your contract verified
    </Link>
  );

  return (
    <div className="flex flex-col gap-3">
      {result.state === 'verified' && (
        <>
          <dl className="divide-y divide-line">
            <Row label="Repository">
              <ExtLink href={`https://github.com/${result.build.owner}/${result.build.repo}`}>
                {result.build.owner}/{result.build.repo}
              </ExtLink>
            </Row>
            <Row label="Commit">
              <ExtLink href={`https://github.com/${result.build.owner}/${result.build.repo}/tree/${result.build.commit}`}>
                {result.build.commit.slice(0, 12)}
              </ExtLink>
              {result.build.ref && <span className="block text-fg-muted">{result.build.ref}</span>}
            </Row>
            {result.build.workflowPath && (
              <Row label="Workflow">
                <ExtLink href={`https://github.com/${result.build.owner}/${result.build.repo}/blob/${result.build.commit}/${result.build.workflowPath}`}>
                  {result.build.workflowPath}
                </ExtLink>
              </Row>
            )}
            {result.build.builderId && (
              <Row label="Builder">
                <span className="text-fg-secondary">{result.build.builderId.replace('https://github.com/', '')}</span>
              </Row>
            )}
            {result.build.runUrl && (
              <Row label="Run">
                <ExtLink href={result.build.runUrl}>{result.build.runUrl.replace(/^https:\/\/github\.com\//, '')}</ExtLink>
              </Row>
            )}
            {(result.build.certIdentity || result.build.certIssuer) && (
              <Row label="Signer">
                {result.build.certIdentity && <span className="block">{result.build.certIdentity.replace('https://github.com/', '')}</span>}
                {result.build.certIssuer && <span className="block text-fg-muted">issuer {result.build.certIssuer.replace('https://', '')}</span>}
              </Row>
            )}
            {result.build.loggedAt && (
              <Row label="Attested">
                {new Date(result.build.loggedAt).toISOString().slice(0, 16).replace('T', ' ')} UTC
                {result.build.rekorLogIndex && (
                  <span className="block">
                    <ExtLink href={`https://search.sigstore.dev/?logIndex=${result.build.rekorLogIndex}`}>Rekor entry {result.build.rekorLogIndex}</ExtLink>
                  </span>
                )}
              </Row>
            )}
            {src.homeDomain && <Row label="Home domain">{src.homeDomain}</Row>}
          </dl>
          <p className="text-xs text-fg-secondary leading-relaxed">
            This means a GitHub Actions run built this exact WASM (hash {shorten(wasmHash, 6)}) from that commit. It does not mean
            the source is safe, audited, or does what its README says. Read the workflow and the code at that commit.
          </p>
          {src.nonStandard && (
            <p className="text-xs text-warn">
              source_repo is &ldquo;{src.raw}&rdquo;; SEP-55 expects github:&lt;owner&gt;/&lt;repo&gt;. Some explorers may not read it.
            </p>
          )}
          <p className="text-xs text-fg-muted">
            Checked against the statement in the attestation, as SEP-55 describes. To also verify the Sigstore signature, download the
            WASM and run:
          </p>
          <CommandLine command={`gh attestation verify ${wasmHash.slice(0, 12)}.wasm --repo ${result.build.owner}/${result.build.repo}`} label="attestation verify command" />
        </>
      )}

      {result.state === 'no-source-repo' && (
        <>
          <p className="text-sm text-fg-secondary">
            The WASM has no <span className="font-mono text-fg">source_repo</span> entry in contractmetav0, so there is no repository to
            check an attestation against. Builds made with the SEP-55 workflow add it automatically.
          </p>
          {guide}
        </>
      )}

      {result.state === 'bad-source-repo' && (
        <>
          <p className="text-sm text-fg-secondary">
            source_repo is <span className="font-mono text-fg break-all">&ldquo;{src.raw}&rdquo;</span>. SEP-55 expects{' '}
            <span className="font-mono text-fg">github:&lt;owner&gt;/&lt;repo&gt;</span>; other hosts are not supported yet.
          </p>
          {guide}
        </>
      )}

      {result.state === 'not-found' && (
        <>
          <p className="text-sm text-fg-secondary">
            source_repo points at{' '}
            {repoUrl ? <ExtLink href={repoUrl}>{src.owner}/{src.repo}</ExtLink> : src.raw}, but GitHub has no attestation for this WASM
            hash there. Either the release was built without an attestation step, the deployed WASM differs from the released one (a local
            rebuild changes the hash), or the repository is private.
          </p>
          {src.nonStandard && <p className="text-xs text-warn">source_repo is not in the github:&lt;owner&gt;/&lt;repo&gt; form SEP-55 expects.</p>}
          {guide}
        </>
      )}

      {result.state === 'mismatch' && (
        <>
          <p className="text-sm text-err">GitHub returned attestations, but none of them pass the SEP-55 checks:</p>
          <ul className="list-disc pl-5 text-xs text-fg-secondary space-y-1 font-mono">
            {result.reasons.map((r) => (
              <li key={r} className="break-words">
                {r}
              </li>
            ))}
          </ul>
          {guide}
        </>
      )}

      {result.state === 'rate-limited' && (
        <>
          <p className="text-sm text-fg-secondary">
            GitHub allows 60 unauthenticated API requests an hour per IP address, and this browser has used them.
            {result.resetAt ? ` The limit resets at ${new Date(result.resetAt).toISOString().slice(11, 16)} UTC.` : ''}
          </p>
          {onRetry && (
            <button type="button" onClick={onRetry} className="h-8 px-3 w-fit rounded-md border border-line-strong bg-surface text-xs text-fg hover:bg-surface-hover">
              Check again
            </button>
          )}
        </>
      )}

      {result.state === 'error' && (
        <>
          <p className="text-sm text-fg-secondary">{result.message}</p>
          {onRetry && (
            <button type="button" onClick={onRetry} className="h-8 px-3 w-fit rounded-md border border-line-strong bg-surface text-xs text-fg hover:bg-surface-hover">
              Check again
            </button>
          )}
        </>
      )}
    </div>
  );
}

export function verificationTone(result: VerificationResult) {
  return { tone: TONE[result.state], word: WORD[result.state] };
}

export default function SourcePanel({ meta, wasmHash }: { meta: { key: string; val: string }[]; wasmHash: string }) {
  const { state, retry } = useVerification(meta, wasmHash);
  const label = state.status === 'done' ? verificationTone(state.result) : null;
  return (
    <Panel title="Source" aside={label ? <span className={label.tone}>{label.word}</span> : <span className="text-fg-muted">checking</span>}>
      <div className="px-4 py-3">
        {state.status === 'loading' ? (
          <div className="flex flex-col gap-2 py-1" aria-busy="true">
            <span className="sr-only">Checking GitHub for a build attestation…</span>
            <div className="skeleton h-3 w-3/4" />
            <div className="skeleton h-3 w-1/2" />
          </div>
        ) : (
          <VerificationBody result={state.result} wasmHash={wasmHash} onRetry={retry} />
        )}
      </div>
    </Panel>
  );
}
