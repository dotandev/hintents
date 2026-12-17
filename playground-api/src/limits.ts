// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

export class QueueFullError extends Error {}

/**
 * A fixed pool of build slots. Each slot owns a warmed cargo target
 * directory, so two builds never share (or wait on) the same cargo lock.
 * Requests beyond the pool wait in a short FIFO queue; beyond that they
 * are refused so the caller can answer 429 instead of piling up.
 */
export class SlotPool {
  private free: number[];
  private waiters: Array<{ resolve: (slot: number) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }> = [];

  constructor(
    readonly size: number,
    private readonly maxQueue: number,
    private readonly maxWaitMs: number,
  ) {
    this.free = Array.from({ length: size }, (_, i) => i);
  }

  get queued(): number {
    return this.waiters.length;
  }

  get busy(): number {
    return this.size - this.free.length;
  }

  acquire(): Promise<number> {
    const slot = this.free.shift();
    if (slot !== undefined) return Promise.resolve(slot);
    if (this.waiters.length >= this.maxQueue) {
      return Promise.reject(new QueueFullError('All build slots are busy and the queue is full.'));
    }
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          this.waiters = this.waiters.filter((w) => w !== waiter);
          reject(new QueueFullError('Timed out waiting for a build slot.'));
        }, this.maxWaitMs),
      };
      this.waiters.push(waiter);
    });
  }

  release(slot: number): void {
    const next = this.waiters.shift();
    if (next) {
      clearTimeout(next.timer);
      next.resolve(slot);
    } else {
      this.free.push(slot);
    }
  }
}

/** Fixed-window request counter per key (client IP). In-memory, per process. */
export class RateLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Returns 0 when allowed, otherwise the seconds until the window resets. */
  check(key: string): number {
    const t = this.now();
    if (this.hits.size > 10_000) this.sweep(t);
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= t) {
      this.hits.set(key, { count: 1, resetAt: t + this.windowMs });
      return 0;
    }
    if (entry.count >= this.limit) return Math.max(1, Math.ceil((entry.resetAt - t) / 1000));
    entry.count++;
    return 0;
  }

  private sweep(t: number): void {
    for (const [k, v] of this.hits) if (v.resetAt <= t) this.hits.delete(k);
  }
}
