// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import express, { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import type { Config } from './config';
import { compileContract, runContract } from './engine';
import { QueueFullError, RateLimiter, SlotPool } from './limits';
import { SpawnError } from './proc';
import { RequestError, validateCode, validateRunRequest } from './requestValidation';
import type { SimResponse } from './simulate';
import { scanSource } from './sourcePolicy';
import type { ErrorBody, RunResponse } from './types';

function trimRaw(raw: SimResponse): unknown {
  const { logs, events, ...rest } = raw as SimResponse & Record<string, unknown>;
  delete (rest as Record<string, unknown>).pprof_profile;
  delete (rest as Record<string, unknown>).flamegraph;
  delete (rest as Record<string, unknown>).lcov_report;
  return {
    ...rest,
    events: (events ?? []).slice(0, 50).map((e) => (e.length > 1000 ? e.slice(0, 1000) + '…' : e)),
    logs: (logs ?? []).slice(0, 100).map((l) => (l.length > 1000 ? l.slice(0, 1000) + '…' : l)),
  };
}

function sendError(res: Response, http: number, body: ErrorBody) {
  if (body.retryAfterSeconds) res.setHeader('Retry-After', String(body.retryAfterSeconds));
  res.status(http).json(body);
}

/** Abort the build or run when the client goes away, so a closed tab frees its slot. */
function abortOnClose(req: Request, res: Response): AbortController {
  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableFinished) controller.abort();
  });
  void req;
  return controller;
}

export function createApp(config: Config) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  const allowed = new Set(config.allowedOrigins);
  app.use(
    cors({
      origin(origin, cb) {
        // No Origin header: same-origin or a non-browser client (curl). CORS
        // does not protect those anyway; rate limits and the queue do.
        if (!origin || allowed.has(origin)) cb(null, true);
        else cb(null, false);
      },
      methods: ['GET', 'POST'],
      allowedHeaders: ['Content-Type'],
      maxAge: 600,
    }),
  );
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use(express.json({ limit: '160kb' }));

  const pool = new SlotPool(config.buildSlots, config.maxQueue, config.queueWaitMs);
  const limiter = new RateLimiter(config.rateLimitPerMinute, 60_000);

  const rateLimit = (req: Request, res: Response, next: NextFunction) => {
    const wait = limiter.check(req.ip ?? 'unknown');
    if (wait > 0) {
      return sendError(res, 429, {
        status: 'rate_limited',
        message: `Too many runs from this address. Try again in ${wait}s.`,
        retryAfterSeconds: wait,
      });
    }
    next();
  };

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      sdk: config.sdkVersion,
      target: config.wasmTarget,
      slots: config.buildSlots,
      busy: pool.busy,
      queued: pool.queued,
      limits: {
        compileTimeoutMs: config.compileTimeoutMs,
        runTimeoutMs: config.runTimeoutMs,
        rateLimitPerMinute: config.rateLimitPerMinute,
      },
    });
  });

  /**
   * Plain JSON by default. With ?stream=1 the response becomes NDJSON once a
   * build slot is held: {"phase":"compiling"}, {"phase":"running"}, then
   * {"result": <body>, "httpStatus": n}. Errors before that point (bad
   * request, rejected source, busy) are ordinary JSON with a status code.
   */
  class Reply {
    private streaming = false;
    constructor(
      private readonly res: Response,
      private readonly stream: boolean,
    ) {}

    phase(phase: 'compiling' | 'running'): void {
      if (!this.stream || this.res.writableEnded) return;
      if (!this.streaming) {
        this.res.status(200);
        this.res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
        this.res.setHeader('X-Accel-Buffering', 'no');
        this.res.flushHeaders();
        this.streaming = true;
      }
      this.res.write(JSON.stringify({ phase }) + '\n');
    }

    send(http: number, body: RunResponse | ErrorBody | Record<string, unknown>): void {
      if (this.res.writableEnded) return;
      if (this.streaming) {
        this.res.end(JSON.stringify({ result: body, httpStatus: http }) + '\n');
        return;
      }
      const retry = (body as ErrorBody).retryAfterSeconds;
      if (retry) this.res.setHeader('Retry-After', String(retry));
      this.res.status(http).json(body);
    }
  }

  const handle =
    (mode: 'compile' | 'run') =>
    async (req: Request, res: Response): Promise<void> => {
      const reply = new Reply(res, req.query.stream === '1');
      let code: string;
      let fn = '';
      let args: ReturnType<typeof validateRunRequest>['args'] = [];
      try {
        if (mode === 'run') {
          const v = validateRunRequest(req.body);
          code = v.code;
          fn = v.fn;
          args = v.args;
        } else {
          code = validateCode(req.body);
        }
      } catch (err) {
        if (err instanceof RequestError) return reply.send(400, { status: 'invalid_request', message: err.message });
        throw err;
      }

      const scan = scanSource(code);
      if (!scan.ok) return reply.send(422, { status: 'rejected', diagnostics: scan.diagnostics });

      const controller = abortOnClose(req, res);
      const queuedAt = Date.now();
      let slot: number;
      try {
        slot = await pool.acquire();
      } catch (err) {
        if (err instanceof QueueFullError) {
          return reply.send(429, { status: 'busy', message: `${err.message} Try again in a few seconds.`, retryAfterSeconds: 5 });
        }
        throw err;
      }

      try {
        const queueMs = Date.now() - queuedAt;
        reply.phase('compiling');
        const compiled = await compileContract(config, code, slot, controller.signal);
        if (compiled.kind === 'aborted') return;
        if (compiled.kind === 'timeout') {
          return reply.send(200, {
            status: 'timeout',
            phase: 'compile',
            limitMs: config.compileTimeoutMs,
            diagnostics: compiled.diagnostics,
            timings: { queueMs, compileMs: compiled.durationMs },
          });
        }
        if (compiled.kind === 'error') {
          return reply.send(200, {
            status: 'compile_error',
            diagnostics: compiled.diagnostics,
            timings: { queueMs, compileMs: compiled.durationMs },
          });
        }
        const wasmInfo = { size: compiled.wasm.length, sha256: compiled.sha256 };
        if (mode === 'compile') {
          return reply.send(200, {
            status: 'compiled',
            diagnostics: compiled.diagnostics,
            wasm: wasmInfo,
            timings: { queueMs, compileMs: compiled.durationMs },
          });
        }

        reply.phase('running');
        const ran = await runContract(config, compiled.wasm, fn, args, controller.signal);
        if (ran.kind === 'aborted') return;
        const timings = {
          queueMs,
          compileMs: compiled.durationMs,
          runMs: ran.kind === 'done' || ran.kind === 'timeout' ? ran.durationMs : undefined,
        };
        if (ran.kind === 'timeout') {
          return reply.send(200, { status: 'timeout', phase: 'run', limitMs: config.runTimeoutMs, diagnostics: compiled.diagnostics, timings });
        }
        if (ran.kind === 'failed') return reply.send(502, { status: 'internal', message: ran.message });

        const r = ran.result;
        const common = {
          function: fn,
          diagnostics: compiled.diagnostics,
          events: r.events,
          diagnosticEvents: r.diagnosticEvents,
          logs: r.logs,
          budget: r.budget,
          wasm: wasmInfo,
          timings,
          raw: trimRaw(ran.raw),
        };
        const body: RunResponse = r.ok
          ? { status: 'success', returnValue: r.returnValue, ...common }
          : { status: 'runtime_error', error: r.error!, ...common };
        reply.send(200, body);
      } catch (err) {
        if (err instanceof SpawnError) {
          const what = err.message.includes(config.erstSimBin) ? 'erst-sim' : 'cargo';
          console.error(`[playground-api] ${err.message}`);
          return reply.send(503, {
            status: 'unavailable',
            message: `The ${what} toolchain is not installed on this server. Run the playground API from its Docker image.`,
          });
        }
        console.error('[playground-api] unexpected error', err);
        reply.send(500, { status: 'internal', message: 'Unexpected server error.' });
      } finally {
        pool.release(slot);
      }
    };

  app.post('/api/run', rateLimit, handle('run'));
  app.post('/api/compile', rateLimit, handle('compile'));

  app.use((_req, res) => sendError(res, 404, { status: 'invalid_request', message: 'Not found.' }));
  // Malformed JSON and oversize bodies land here.
  app.use((err: Error & { type?: string; status?: number }, _req: Request, res: Response, _next: NextFunction) => {
    if (err.type === 'entity.too.large') return sendError(res, 413, { status: 'invalid_request', message: 'Request body is too large.' });
    if (err.type === 'entity.parse.failed') return sendError(res, 400, { status: 'invalid_request', message: 'Request body is not valid JSON.' });
    console.error('[playground-api] unexpected error', err);
    sendError(res, err.status ?? 500, { status: 'internal', message: 'Unexpected server error.' });
  });

  return app;
}
