// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// Share links keep the whole playground state in the URL hash, so nothing
// is stored server-side. Format: #s=<z|b><base64url>, where z means the JSON
// was deflate-raw compressed with CompressionStream and b means plain.

export interface SharedState {
  code: string;
  fn: string;
  /** Argument field text by parameter name. */
  args: Record<string, string>;
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(s: string): Uint8Array {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function pipe(bytes: Uint8Array, stream: GenerateTransformStream): Promise<Uint8Array> {
  const out = new Blob([bytes as BlobPart]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(out).arrayBuffer());
}

type GenerateTransformStream = TransformStream<Uint8Array, Uint8Array>;

const canCompress = () => typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined';

export async function encodeShare(state: SharedState): Promise<string> {
  const json = new TextEncoder().encode(JSON.stringify({ v: 1, c: state.code, f: state.fn, a: state.args }));
  if (canCompress()) {
    try {
      const packed = await pipe(json, new CompressionStream('deflate-raw') as unknown as GenerateTransformStream);
      return 'z' + toBase64Url(packed);
    } catch {
      // fall through to plain
    }
  }
  return 'b' + toBase64Url(json);
}

export async function decodeShare(payload: string): Promise<SharedState | null> {
  try {
    const kind = payload[0];
    let bytes = fromBase64Url(payload.slice(1));
    if (kind === 'z') {
      if (!canCompress()) return null;
      bytes = await pipe(bytes, new DecompressionStream('deflate-raw') as unknown as GenerateTransformStream);
    } else if (kind !== 'b') return null;
    const data = JSON.parse(new TextDecoder().decode(bytes));
    if (typeof data?.c !== 'string' || typeof data?.f !== 'string') return null;
    // A null-prototype object and Rust-identifier keys only: a crafted link
    // cannot set __proto__ or constructor.
    const args: Record<string, string> = Object.create(null);
    if (data.a && typeof data.a === 'object') {
      for (const [k, v] of Object.entries(data.a)) {
        if (typeof v === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(k)) args[k] = v.slice(0, 4096);
      }
    }
    return { code: data.c.slice(0, 64 * 1024), fn: data.f.slice(0, 32), args };
  } catch {
    return null;
  }
}

export function readShareHash(): string | null {
  const m = /[#&]s=([A-Za-z0-9_-]+)/.exec(window.location.hash);
  return m ? m[1] : null;
}
