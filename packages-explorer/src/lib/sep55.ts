// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// SEP-55 contract build verification, done in the browser:
//   1. read source_repo (and home_domain) from the WASM's contractmetav0
//   2. GET https://api.github.com/repos/<owner>/<repo>/attestations/sha256:<wasm_hash>
//   3. decode attestations[i].bundle.dsseEnvelope.payload (in-toto Statement v1)
//   4. require subject[0].digest.sha256 == wasm hash and
//      predicate.buildDefinition.resolvedDependencies[0].uri == the repo
// This follows the "Attestation Verification Flow" in SEP-55 v0.4.1. It does
// not check the Sigstore signature chain; `gh attestation verify` does.

export interface SourceMeta {
  raw: string | null;
  owner: string | null;
  repo: string | null;
  /** True when the value is not in the SEP-55 form github:<owner>/<repo>. */
  nonStandard: boolean;
  homeDomain: string | null;
}

export function readSourceMeta(meta: { key: string; val: string }[]): SourceMeta {
  const raw = meta.find((m) => m.key === 'source_repo')?.val ?? null;
  const homeDomain = meta.find((m) => m.key === 'home_domain')?.val ?? null;
  if (!raw) return { raw: null, owner: null, repo: null, nonStandard: false, homeDomain };
  const standard = raw.match(/^github:([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/);
  if (standard) return { raw, owner: standard[1], repo: standard[2], nonStandard: false, homeDomain };
  const loose = raw.match(/^(?:https?:\/\/github\.com\/)?([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/);
  if (loose) return { raw, owner: loose[1], repo: loose[2], nonStandard: true, homeDomain };
  return { raw, owner: null, repo: null, nonStandard: true, homeDomain };
}

export interface VerifiedBuild {
  owner: string;
  repo: string;
  commit: string;
  ref: string | null;
  workflowPath: string | null;
  workflowRef: string | null;
  builderId: string | null;
  runUrl: string | null;
  artifactName: string | null;
  /** When the signature was logged in Sigstore's Rekor transparency log. */
  loggedAt: number | null;
  rekorLogIndex: string | null;
  certIssuer: string | null;
  certIdentity: string | null;
  eventName: string | null;
  attestationCount: number;
}

export type VerificationResult =
  | { state: 'verified'; build: VerifiedBuild; source: SourceMeta }
  | { state: 'mismatch'; source: SourceMeta; reasons: string[] }
  | { state: 'not-found'; source: SourceMeta }
  | { state: 'no-source-repo'; source: SourceMeta }
  | { state: 'bad-source-repo'; source: SourceMeta }
  | { state: 'rate-limited'; source: SourceMeta; resetAt: number | null }
  | { state: 'error'; source: SourceMeta; message: string };

type Json = unknown;
const o = (v: Json): Record<string, Json> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, Json>) : {});
const a = (v: Json): Json[] => (Array.isArray(v) ? v : []);
const s = (v: Json): string | null => (typeof v === 'string' ? v : null);

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Reads the issuer and the workflow identity out of the Fulcio certificate
 * without a full X.509 parser: both are plain URLs inside the DER bytes.
 */
function certStrings(rawBytes: string | null) {
  if (!rawBytes) return { issuer: null, identity: null };
  try {
    const bytes = b64ToBytes(rawBytes);
    const text = Array.from(bytes, (c) => (c >= 32 && c < 127 ? String.fromCharCode(c) : ' ')).join('');
    const issuer = text.match(/https:\/\/token\.actions\.githubusercontent\.com/)?.[0] ?? null;
    // The workflow identity is the certificate's SAN: a DER GeneralName URI,
    // tag 0x86, then a one-byte length (identities are under 128 bytes).
    let identity: string | null = null;
    const needle = 'https://github.com/';
    for (let i = 2; i < bytes.length && !identity; i++) {
      if (bytes[i - 2] !== 0x86) continue;
      const len = bytes[i - 1];
      if (len >= 0x80 || i + len > bytes.length) continue;
      const candidate = text.slice(i, i + len);
      if (candidate.startsWith(needle) && candidate.includes('/.github/workflows/')) identity = candidate;
    }
    return { issuer, identity };
  } catch {
    return { issuer: null, identity: null };
  }
}

const cache = new Map<string, Promise<VerificationResult>>();

export function verifySource(meta: { key: string; val: string }[], wasmHash: string): Promise<VerificationResult> {
  const source = readSourceMeta(meta);
  if (!source.raw) return Promise.resolve({ state: 'no-source-repo', source });
  if (!source.owner || !source.repo) return Promise.resolve({ state: 'bad-source-repo', source });
  return verifyRepoHash(source, wasmHash.toLowerCase());
}

/** For the checker: a repo typed by the person instead of read from meta. */
export function verifyWithRepo(repoInput: string, wasmHash: string, homeDomain: string | null = null): Promise<VerificationResult> {
  const source = { ...readSourceMeta([{ key: 'source_repo', val: repoInput.trim() }]), nonStandard: false, homeDomain };
  if (!source.owner || !source.repo) return Promise.resolve({ state: 'bad-source-repo', source });
  return verifyRepoHash(source, wasmHash.toLowerCase());
}

function verifyRepoHash(source: SourceMeta, hash: string): Promise<VerificationResult> {
  const key = `${source.owner}/${source.repo}:${hash}`.toLowerCase();
  let hit = cache.get(key);
  if (!hit) {
    hit = fetchAndCheck(source, hash);
    cache.set(key, hit);
    hit.then((r) => {
      if (r.state === 'rate-limited' || r.state === 'error') cache.delete(key);
    });
  }
  return hit;
}

async function fetchAndCheck(source: SourceMeta, hash: string): Promise<VerificationResult> {
  const owner = source.owner as string;
  const repo = source.repo as string;
  let res: Response;
  try {
    res = await fetch(`https://api.github.com/repos/${owner}/${repo}/attestations/sha256:${hash}`, {
      headers: { Accept: 'application/vnd.github+json' },
    });
  } catch {
    return { state: 'error', source, message: 'Could not reach the GitHub API.' };
  }

  if (res.status === 403 || res.status === 429) {
    const remaining = res.headers.get('x-ratelimit-remaining');
    const reset = Number(res.headers.get('x-ratelimit-reset')) || null;
    if (remaining === '0' || res.status === 429) return { state: 'rate-limited', source, resetAt: reset ? reset * 1000 : null };
    return { state: 'error', source, message: `GitHub answered HTTP ${res.status}.` };
  }
  if (res.status === 404) return { state: 'not-found', source };
  if (!res.ok) return { state: 'error', source, message: `GitHub answered HTTP ${res.status}.` };

  let body: Json;
  try {
    body = await res.json();
  } catch {
    return { state: 'error', source, message: 'GitHub returned something that is not JSON.' };
  }
  const attestations = a(o(body).attestations);
  if (attestations.length === 0) return { state: 'not-found', source };

  const expectedRepo = `https://github.com/${owner}/${repo}`.toLowerCase();
  const reasons: string[] = [];

  for (const att of attestations) {
    const bundle = o(o(att).bundle);
    const payloadB64 = s(o(bundle.dsseEnvelope).payload);
    if (!payloadB64) {
      reasons.push('An attestation has no DSSE payload.');
      continue;
    }
    let statement: Record<string, Json>;
    try {
      statement = o(JSON.parse(new TextDecoder().decode(b64ToBytes(payloadB64))));
    } catch {
      reasons.push('An attestation payload is not valid JSON.');
      continue;
    }
    const subject = o(a(statement.subject)[0]);
    const digest = s(o(subject.digest).sha256)?.toLowerCase();
    const buildDef = o(o(statement.predicate).buildDefinition);
    const dep = o(a(buildDef.resolvedDependencies)[0]);
    const uri = s(dep.uri) ?? '';
    const commit = s(o(dep.digest).gitCommit);

    if (digest !== hash) {
      reasons.push(`Attested subject hash ${digest ?? 'missing'} does not match the WASM hash.`);
      continue;
    }
    const uriRepo = uri.replace(/^git\+/, '').split('@')[0].toLowerCase();
    if (uriRepo !== expectedRepo) {
      reasons.push(`The attestation was built from ${uriRepo || 'an unknown repository'}, not ${expectedRepo}.`);
      continue;
    }
    if (!commit) {
      reasons.push('The attestation names no git commit.');
      continue;
    }

    const workflow = o(o(buildDef.externalParameters).workflow);
    const runDetails = o(o(statement.predicate).runDetails);
    const vm = o(bundle.verificationMaterial);
    const tlog = o(a(vm.tlogEntries)[0]);
    const cert = certStrings(s(o(vm.certificate).rawBytes) ?? s(o(a(o(vm.x509CertificateChain).certificates)[0]).rawBytes));
    const integrated = Number(s(tlog.integratedTime) ?? tlog.integratedTime);

    return {
      state: 'verified',
      source,
      build: {
        owner,
        repo,
        commit,
        ref: uri.includes('@') ? uri.split('@').slice(1).join('@') : null,
        workflowPath: s(workflow.path),
        workflowRef: s(workflow.ref),
        builderId: s(o(runDetails.builder).id),
        runUrl: s(o(runDetails.metadata).invocationId),
        artifactName: s(subject.name),
        loggedAt: Number.isFinite(integrated) && integrated > 0 ? integrated * 1000 : null,
        rekorLogIndex: s(tlog.logIndex) ?? (typeof tlog.logIndex === 'number' ? String(tlog.logIndex) : null),
        certIssuer: cert.issuer,
        certIdentity: cert.identity,
        eventName: s(o(o(buildDef.internalParameters).github).event_name),
        attestationCount: attestations.length,
      },
    };
  }
  return { state: 'mismatch', source, reasons: Array.from(new Set(reasons)) };
}
