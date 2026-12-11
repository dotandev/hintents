// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import type { TransactionAnalysis } from '@erstt/core';
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { ReviewSheet } from './SigningReview.js';

/**
 * The `review` function for withErstReview (from @erstt/client), shown as a
 * modal dialog. Render `dialog` once; call `review(analysis)` and await the
 * user's answer.
 *
 *   const { review, dialog } = useReviewer();
 *   const kit = useMemo(() => withErstReview(StellarWalletsKit, { client: erst, review }), [review]);
 *   return <>{dialog}<App kit={kit} /></>;
 */
export function useReviewer(): { review: (analysis: TransactionAnalysis) => Promise<boolean>; dialog: ReactElement | null } {
  const [pending, setPending] = useState<{ analysis: TransactionAnalysis; resolve: (ok: boolean) => void } | null>(null);
  const ref = useRef<HTMLDialogElement>(null);

  const review = useCallback(
    (analysis: TransactionAnalysis) =>
      new Promise<boolean>((resolve) => {
        setPending({ analysis, resolve });
      }),
    [],
  );

  useEffect(() => {
    const d = ref.current;
    if (pending && d && !d.open) d.showModal();
  }, [pending]);

  const answer = (ok: boolean) => {
    ref.current?.close();
    pending?.resolve(ok);
    setPending(null);
  };

  const dialog = pending ? (
    <dialog ref={ref} className="erst-dialog" aria-label="Review this transaction before signing" onCancel={() => answer(false)}>
      <ReviewSheet analysis={pending.analysis} onApprove={() => answer(true)} onReject={() => answer(false)} />
    </dialog>
  ) : null;

  return { review, dialog };
}
