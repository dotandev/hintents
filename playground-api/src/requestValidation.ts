// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import type { xdr } from '@stellar/stellar-base';
import { ArgError, parseArgs } from './scval';
import { MAX_SOURCE_BYTES, maskSource } from './sourcePolicy';

export class RequestError extends Error {}

export interface ValidRun {
  code: string;
  fn: string;
  args: xdr.ScVal[];
}

const FN_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;

export function validateCode(body: unknown): string {
  if (!body || typeof body !== 'object') throw new RequestError('Send a JSON object body.');
  const { code } = body as Record<string, unknown>;
  if (typeof code !== 'string' || code.trim() === '') throw new RequestError('"code" must be a non-empty string.');
  if (Buffer.byteLength(code, 'utf8') > MAX_SOURCE_BYTES) {
    throw new RequestError(`"code" is larger than ${MAX_SOURCE_BYTES / 1024} KiB.`);
  }
  return code;
}

/** Validate a /api/run body. Throws RequestError with a message safe to show the user. */
export function validateRunRequest(body: unknown): ValidRun {
  const code = validateCode(body);
  const { function: fn, args } = body as Record<string, unknown>;
  if (typeof fn !== 'string' || !FN_NAME.test(fn)) {
    throw new RequestError('"function" must be a contract function name: letters, digits and _, at most 32 characters.');
  }
  // Cheap check before spending a build: the function has to be defined in the source.
  if (!new RegExp(`(?<![A-Za-z0-9_])fn\\s+${fn}\\s*[(<]`).test(maskSource(code))) {
    throw new RequestError(`No function named "${fn}" in the source. Check the spelling, or pick one from the list.`);
  }
  try {
    return { code, fn, args: parseArgs(args) };
  } catch (err) {
    if (err instanceof ArgError) throw new RequestError(err.message);
    throw err;
  }
}
