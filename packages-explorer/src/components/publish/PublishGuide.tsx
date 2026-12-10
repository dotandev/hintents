// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import React, { useId, useMemo, useState } from 'react';
import { NETWORKS, NETWORK_IDS, type NetworkId } from '@/lib/networks';
import { fetchWasm, lookupContract, normalizeId, LookupError } from '@/lib/soroban';
import { readSourceMeta, verifySource, verifyWithRepo, type VerificationResult } from '@/lib/sep55';
import CommandLine from '../CommandLine';
import CopyButton from '../CopyButton';
import { VerificationBody, verificationTone } from '../contract/SourcePanel';

const HASH = /^[0-9a-f]{64}$/i;
const CONTRACT = /^C[A-Z2-7]{55}$/;
const REPO = /^(?:github:|https?:\/\/github\.com\/)?([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/;

type Trigger = 'tag' | 'manual';

function yamlString(v: string) {
  return `'${v.replace(/'/g, "''")}'`;
}

function buildWorkflow(f: { pkg: string; path: string; makeTarget: string; homeDomain: string; trigger: Trigger }) {
  const on =
    f.trigger === 'tag'
      ? `on:
  push:
    tags:
      - 'v*'  # runs when a tag such as v1.0.0 is pushed`
      : `on:
  workflow_dispatch:
    inputs:
      release_name:
        description: 'Unique release name (e.g. v1.0.0)'
        required: true
        type: string`;
  const releaseName = f.trigger === 'tag' ? '${{ github.ref_name }}' : '${{ github.event.inputs.release_name }}';
  const withLines = [
    `      release_name: ${releaseName}`,
    `      release_description: 'Contract release'`,
    f.path.trim() ? `      relative_path: ${yamlString(JSON.stringify([f.path.trim()]))}` : null,
    f.pkg.trim() ? `      package: ${yamlString(f.pkg.trim())}` : null,
    f.makeTarget.trim() ? `      make_target: ${yamlString(f.makeTarget.trim())}` : null,
    f.homeDomain.trim() ? `      home_domain: ${yamlString(f.homeDomain.trim())}` : null,
  ].filter(Boolean);
  return `name: Build and Release
${on}

permissions:  # needed to create the release and the attestation
  id-token: write
  contents: write
  attestations: write

jobs:
  release-contract:
    uses: stellar-expert/soroban-build-workflow/.github/workflows/release.yml@main
    with:
${withLines.join('\n')}
    secrets:
      release_token: \${{ secrets.GITHUB_TOKEN }}
`;
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className="grid grid-cols-[2.25rem_minmax(0,1fr)] gap-4 pb-10 last:pb-0">
      <div className="flex flex-col items-center">
        <span className="flex items-center justify-center w-9 h-9 rounded-lg border border-line-strong bg-bg-elevated font-mono text-sm text-fg">{n}</span>
        <span className="mt-2 w-px flex-1 bg-line" aria-hidden="true" />
      </div>
      <div className="pt-1.5 min-w-0">
        <h2 className="text-lg font-semibold mb-2">{title}</h2>
        {children}
      </div>
    </li>
  );
}

function Field({
  label,
  hint,
  value,
  onChange,
  placeholder,
  invalid,
}: {
  label: string;
  hint?: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  invalid?: string | null;
}) {
  const id = useId();
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="block text-sm text-fg mb-1">
        {label}
      </label>
      <input
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        spellCheck={false}
        autoComplete="off"
        aria-invalid={!!invalid}
        className={`w-full h-9 rounded-md border bg-bg px-2.5 font-mono text-base sm:text-[13px] text-fg placeholder:text-fg-muted outline-none focus:border-accent ${
          invalid ? 'border-err' : 'border-line-strong'
        }`}
      />
      {invalid ? <p className="mt-1 text-xs text-err">{invalid}</p> : hint ? <p className="mt-1 text-xs text-fg-muted">{hint}</p> : null}
    </div>
  );
}

export default function PublishGuide() {
  const [repo, setRepo] = useState('');
  const [pkg, setPkg] = useState('');
  const [path, setPath] = useState('');
  const [makeTarget, setMakeTarget] = useState('');
  const [homeDomain, setHomeDomain] = useState('');
  const [trigger, setTrigger] = useState<Trigger>('tag');

  const repoMatch = repo.trim().match(REPO);
  const repoName = repoMatch ? `${repoMatch[1]}/${repoMatch[2]}` : '<owner>/<repo>';
  const domainProblem = homeDomain.trim() && !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(homeDomain.trim()) ? 'A bare domain such as example.com, without https:// or a path.' : null;
  const yaml = useMemo(() => buildWorkflow({ pkg, path, makeTarget, homeDomain: domainProblem ? '' : homeDomain, trigger }), [pkg, path, makeTarget, homeDomain, trigger, domainProblem]);
  // The workflow names release assets <package>_v<Cargo.toml version>.wasm.
  const wasmName = `${pkg.trim() || '<package>'}_v<version>.wasm`;

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 py-14 sm:py-20">
      <p className="font-mono text-xs text-fg-muted mb-4">verified build · SEP-55</p>
      <h1 className="text-3xl sm:text-4xl font-semibold tracking-tight mb-4 text-balance">Get your contract&apos;s build verified</h1>
      <p className="text-lg text-fg-secondary leading-relaxed mb-12 text-pretty">
        Stellar doesn&apos;t store source code on chain. SEP-55 links a deployed WASM to the GitHub Actions run that built it: the
        build writes <span className="font-mono text-fg text-base">source_repo</span> into the WASM, and GitHub signs an attestation
        for the WASM&apos;s hash. Anyone can then check that link without trusting you or this site.
      </p>

      <ol className="mb-16">
        <Step n={1} title="Add the build workflow">
          <p className="text-fg-secondary mb-4">
            Fill in what you know; the YAML updates as you type. It calls the reference{' '}
            <a href="https://github.com/stellar-expert/soroban-build-workflow" target="_blank" rel="noopener noreferrer" className="text-fg underline underline-offset-2">
              stellar-expert/soroban-build-workflow
            </a>
            , which builds with the Stellar CLI, adds <span className="font-mono text-fg text-sm">source_repo=github:&lt;owner&gt;/&lt;repo&gt;</span>{' '}
            (and <span className="font-mono text-fg text-sm">home_domain</span> if set), publishes a release and attests the WASM.
          </p>
          <div className="rounded-xl border border-line bg-bg-elevated p-4 grid gap-4 sm:grid-cols-2 mb-4">
            <Field label="GitHub repository" value={repo} onChange={setRepo} placeholder="owner/repo" hint="Used in the commands below." invalid={repo.trim() && !repoMatch ? 'Use owner/repo or a github.com URL.' : null} />
            <Field label="Cargo package (optional)" value={pkg} onChange={setPkg} placeholder="my-contract" hint="Builds the working directory when empty." />
            <Field label="Contract directory (optional)" value={path} onChange={setPath} placeholder="contracts/my-contract" hint="Relative to the repository root." />
            <Field label="Make target (optional)" value={makeTarget} onChange={setMakeTarget} placeholder="build-dependencies" hint="Runs before the build, if you need one." />
            <Field label="Home domain (optional)" value={homeDomain} onChange={setHomeDomain} placeholder="example.com" hint="Domain hosting your stellar.toml (SEP-1)." invalid={domainProblem} />
            <div>
              <p className="text-sm text-fg mb-1" id="trigger-label">
                Run the build when
              </p>
              <div role="radiogroup" aria-labelledby="trigger-label" className="flex flex-col gap-1.5 text-sm">
                {(
                  [
                    ['tag', 'A version tag (v*) is pushed'],
                    ['manual', 'I start it from the Actions tab'],
                  ] as const
                ).map(([v, l]) => (
                  <label key={v} className="flex items-center gap-2 text-fg-secondary cursor-pointer">
                    <input type="radio" name="trigger" checked={trigger === v} onChange={() => setTrigger(v)} className="accent-[var(--accent)]" />
                    {l}
                  </label>
                ))}
              </div>
            </div>
          </div>
          <div className="rounded-xl border border-line bg-bg overflow-hidden">
            <div className="flex items-center justify-between gap-3 h-9 px-3 border-b border-line bg-surface font-mono text-[11px] text-fg-secondary">
              <span>.github/workflows/release.yml</span>
              <CopyButton value={yaml} label="workflow YAML" />
            </div>
            <pre className="p-3 font-mono text-[12px] leading-relaxed text-fg overflow-x-auto">{yaml}</pre>
          </div>
          <p className="mt-3 text-xs text-fg-muted">
            <span className="font-mono">@main</span> follows the workflow&apos;s latest version. Pin it to a commit SHA if you want the build
            pipeline itself to stay fixed.
          </p>
        </Step>

        <Step n={2} title="Cut a release">
          <p className="text-fg-secondary mb-3">
            {trigger === 'tag'
              ? 'Push a version tag. CI builds the contract, attaches the WASM to a GitHub release and records the attestation.'
              : 'Open the Actions tab, choose Build and Release, and run it with a unique release name.'}
          </p>
          {trigger === 'tag' && <CommandLine command="git tag v1.0.0 && git push origin v1.0.0" label="tag command" />}
          <p className="mt-3 text-xs text-fg-muted">The run&apos;s summary lists the SHA-256 of each WASM. That hash is what will be deployed.</p>
        </Step>

        <Step n={3} title="Deploy that exact WASM">
          <p className="text-fg-secondary mb-3">
            Deploy the file from the release, not a local build: a rebuild on another machine usually produces a different hash, and the
            attestation only covers the released one.
          </p>
          <div className="flex flex-col gap-2">
            <CommandLine command={`gh release download v1.0.0 --repo ${repoName} --pattern '*.wasm'`} label="download command" />
            <CommandLine command={`sha256sum ${wasmName}`} label="hash command" />
            <CommandLine command={`stellar contract deploy --wasm ${wasmName} --source-account <account> --network testnet`} label="deploy command" />
          </div>
          <p className="mt-3 text-sm text-fg-secondary">
            Upgrading an existing contract? Upload the released file with{' '}
            <span className="font-mono text-fg text-[13px]">stellar contract upload --wasm {wasmName} --source-account &lt;account&gt; --network testnet</span> and pass the
            printed hash to your contract&apos;s upgrade function.
          </p>
          <p className="mt-3 text-xs text-fg-muted">
            For mainnet, add the network once:{' '}
            <span className="font-mono break-all">
              stellar network add mainnet --rpc-url {NETWORKS.mainnet.defaultRpcUrl} --network-passphrase &quot;{NETWORKS.mainnet.passphrase}&quot;
            </span>
          </p>
        </Step>

        <Step n={4} title="Check it">
          <p className="text-fg-secondary mb-4">
            Paste the deployed contract ID. The checker runs the SEP-55 verification flow and tells you which step is missing.
          </p>
          <Checker defaultRepo={repoMatch ? repoName : ''} />
        </Step>
      </ol>

      <section className="rounded-xl border border-line bg-bg-elevated p-5 sm:p-6 flex flex-col gap-3">
        <h2 className="font-semibold">What a verified build proves, and what it doesn&apos;t</h2>
        <ul className="list-disc pl-5 text-sm text-fg-secondary space-y-2">
          <li>
            It proves that a GitHub Actions run in the named repository built this exact WASM from a specific commit, using the workflow
            file you can read at that commit.
          </li>
          <li>
            It does not prove the code is safe, audited, or matches its documentation, and it says nothing about who controls the contract
            after deployment. Read the code and the workflow.
          </li>
          <li>
            The attestation is public data on GitHub, signed through Sigstore. Stellar Lab&apos;s contract explorer and stellar.expert read
            the same <span className="font-mono text-fg">source_repo</span> meta and attestation, so one release verifies the contract
            everywhere. Nothing is uploaded to this site and there is no account to create.
          </li>
          <li>Only GitHub is supported for now; the github: prefix in source_repo leaves room for other hosts later.</li>
        </ul>
        <p className="text-xs text-fg-muted">
          Specification:{' '}
          <a href="https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0055.md" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-fg">
            SEP-55 Contract Build Verification
          </a>
        </p>
      </section>
    </div>
  );
}

/* --------------------------------------------------------------- checker */

type CheckState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | {
      status: 'done';
      hash: string;
      contractId: string | null;
      hasSourceRepo: boolean;
      result: VerificationResult;
    };

function Checker({ defaultRepo }: { defaultRepo: string }) {
  const [network, setNetwork] = useState<NetworkId>('testnet');
  const [target, setTarget] = useState('');
  const [repo, setRepo] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [state, setState] = useState<CheckState>({ status: 'idle' });

  const run = async (e: React.FormEvent) => {
    e.preventDefault();
    const t = target.trim();
    const isHash = HASH.test(t);
    const isContract = CONTRACT.test(t.toUpperCase());
    if (!isHash && !isContract) {
      setProblem('Enter a contract ID (C…) or a 64-character WASM hash.');
      return;
    }
    const repoInput = repo.trim() || defaultRepo;
    if (repoInput && !REPO.test(repoInput)) {
      setProblem('The repository should look like owner/repo.');
      return;
    }
    setProblem(null);
    setState({ status: 'loading' });
    try {
      let hash: string;
      let meta: { key: string; val: string }[] = [];
      let contractId: string | null = null;
      if (isContract) {
        const info = await lookupContract(network, normalizeId(t));
        if (info.executable.kind !== 'wasm') throw new Error('That is a Stellar asset contract: it is built into the protocol and has no WASM to verify.');
        if (!info.executable.code) throw new Error('The contract’s WASM code entry is not available (archived and evicted). Restore it first.');
        hash = info.executable.hash;
        meta = info.executable.meta;
        contractId = info.contractId;
      } else {
        hash = t.toLowerCase();
        const w = await fetchWasm(network, hash);
        if (w.code) meta = w.meta;
        else if (!repoInput) throw new Error(`No WASM with this hash is uploaded on ${NETWORKS[network].label.toLowerCase()}. Add the repository to check the attestation anyway.`);
      }
      const hasSourceRepo = !!readSourceMeta(meta).raw;
      const result = hasSourceRepo && !repo.trim() ? await verifySource(meta, hash) : repoInput ? await verifyWithRepo(repoInput, hash) : await verifySource(meta, hash);
      setState({ status: 'done', hash, contractId, hasSourceRepo, result });
    } catch (err) {
      setState({ status: 'error', message: err instanceof LookupError || err instanceof Error ? err.message : String(err) });
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <form onSubmit={run} className="rounded-xl border border-line bg-bg-elevated p-4 flex flex-col gap-4" noValidate>
        <div role="radiogroup" aria-label="Network" className="flex w-fit rounded-lg bg-surface p-0.5">
          {NETWORK_IDS.map((n) => (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={n === network}
              onClick={() => setNetwork(n)}
              className={`h-8 px-3 rounded-md font-mono text-xs ${n === network ? 'bg-bg-elevated border border-line-strong text-fg' : 'text-fg-muted hover:text-fg-secondary'}`}
            >
              {NETWORKS[n].label.toLowerCase()}
            </button>
          ))}
        </div>
        <Field label="Contract ID or WASM hash" value={target} onChange={setTarget} placeholder="C… or 64 hex characters" invalid={problem} />
        <Field
          label="Repository (optional)"
          value={repo}
          onChange={setRepo}
          placeholder={defaultRepo || 'owner/repo'}
          hint="Only needed when the WASM has no source_repo, or to test a repository before rebuilding."
        />
        <button type="submit" disabled={state.status === 'loading'} className="h-10 px-4 w-fit rounded-lg bg-accent text-accent-fg text-sm font-semibold hover:brightness-110 disabled:opacity-60">
          {state.status === 'loading' ? 'Checking…' : 'Check verification'}
        </button>
      </form>

      {state.status === 'error' && (
        <p role="alert" className="text-sm text-err">
          {state.message}
        </p>
      )}

      {state.status === 'done' && <CheckerResult state={state} network={network} />}
    </div>
  );
}

function CheckerResult({ state, network }: { state: Extract<CheckState, { status: 'done' }>; network: NetworkId }) {
  const r = state.result;
  const { tone, word } = verificationTone(r);
  const steps: { label: string; ok: boolean | null; fix?: string }[] = [
    { label: `WASM found on ${NETWORKS[network].label.toLowerCase()}`, ok: true },
    {
      label: 'source_repo in contractmetav0',
      ok: state.hasSourceRepo ? !r.source.nonStandard || r.state === 'verified' : false,
      fix: state.hasSourceRepo ? undefined : 'Build with the workflow in step 1; it passes --meta source_repo=github:<owner>/<repo> to the Stellar CLI.',
    },
    {
      label: 'Attestation on GitHub for this hash',
      ok: r.state === 'verified' || r.state === 'mismatch' ? true : r.state === 'not-found' ? false : null,
      fix:
        r.state === 'not-found'
          ? 'Deploy the WASM attached to the release (step 3) instead of a local build, and make sure the release run finished its attestation step. Private repositories need authentication, which this page does not use.'
          : undefined,
    },
    {
      label: 'Subject hash and repository match',
      ok: r.state === 'verified' ? true : r.state === 'mismatch' ? false : null,
      fix: r.state === 'mismatch' ? 'The attestation belongs to a different build or repository. Point source_repo at the repository whose workflow built this file.' : undefined,
    },
  ];

  return (
    <div className="rounded-xl border border-line bg-bg-elevated overflow-hidden">
      <div className="flex items-center justify-between gap-3 h-9 px-4 border-b border-line bg-surface font-mono text-[11px]">
        <span className="text-fg-secondary truncate min-w-0">{state.contractId ?? `wasm ${state.hash.slice(0, 12)}…`}</span>
        <span className={`${tone} whitespace-nowrap shrink-0`}>{word}</span>
      </div>
      <ol className="px-4 py-3 flex flex-col gap-2 border-b border-line">
        {steps.map((s) => (
          <li key={s.label} className="text-sm">
            <span className="flex items-center gap-2">
              <span className={`status-dot ${s.ok === true ? 'text-ok' : s.ok === false ? 'text-err' : 'text-fg-muted'}`} aria-hidden="true" />
              <span className={s.ok === null ? 'text-fg-muted' : 'text-fg'}>{s.label}</span>
              <span className="sr-only">{s.ok === true ? 'passed' : s.ok === false ? 'failed' : 'not checked'}</span>
            </span>
            {s.fix && <span className="block pl-4 text-xs text-fg-secondary mt-0.5">{s.fix}</span>}
          </li>
        ))}
      </ol>
      <div className="px-4 py-3">
        <VerificationBody result={r} wasmHash={state.hash} showGuideLink={false} />
      </div>
    </div>
  );
}
