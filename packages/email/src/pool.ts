import { createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import type { EmailDocumentInput } from '@mailora/shared';
import type { RenderOptions, RenderResult } from './render.js';
import type { RenderRequest } from './render-worker.js';

export interface RenderPoolOptions {
  /** A render taking longer is abandoned and its worker replaced. */
  timeoutMs?: number;
  /** The worker exits after this long without work, returning its memory. */
  idleMs?: number;
  /** Renders waiting beyond this are refused (RENDER_BUSY). */
  maxQueue?: number;
  /** Heap cap for the worker, in megabytes. */
  maxHeapMb?: number;
  /** Identical renders served from memory; 0 turns caching off. */
  cacheEntries?: number;
  /** Extra time allowed for the render that starts a fresh worker (loading MJML). */
  startupMs?: number;
  /** A render still waiting in the queue after this long is refused (RENDER_BUSY). */
  queueWaitMs?: number;
}

export type RenderPoolErrorCode =
  'RENDER_BUSY' | 'RENDER_TIMEOUT' | 'RENDER_FAILED' | 'RENDER_CLOSED';

export class RenderPoolError extends Error {
  constructor(
    readonly code: RenderPoolErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'RenderPoolError';
  }
}

export interface RenderPool {
  render(doc: EmailDocumentInput, options?: RenderOptions): Promise<RenderResult>;
  close(): Promise<void>;
  /** For tests and health checks. */
  stats(): { running: boolean; queued: number; cached: number; renders: number };
}

interface Job {
  request: Omit<RenderRequest, 'id'>;
  key: string;
  queuedAt: number;
  /** Callers waiting for this render: identical concurrent requests share one. */
  waiters: { resolve: (r: RenderResult) => void; reject: (e: Error) => void }[];
}

/** Cached results are shared between callers, so none may change them. */
function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

/**
 * Start the worker: built JS in production; in development and tests the
 * TypeScript source, loaded through tsx (workers do not inherit loaders).
 */
function spawnWorker(maxHeapMb: number): Worker {
  const resourceLimits = { maxOldGenerationSizeMb: maxHeapMb };
  if (!import.meta.url.endsWith('.ts')) {
    return new Worker(new URL('./render-worker.js', import.meta.url), { resourceLimits });
  }
  const source = new URL('./render-worker.ts', import.meta.url).href;
  const tsx = import.meta.resolve('tsx/esm/api');
  const bootstrap = `import(${JSON.stringify(tsx)}).then((m) => { m.register(); return import(${JSON.stringify(source)}); })`;
  // Workspace packages must resolve to their sources too, as in the parent.
  const execArgv = process.execArgv.some((arg) => arg.includes('conditions'))
    ? process.execArgv
    : [...process.execArgv, '--conditions=source'];
  return new Worker(bootstrap, { eval: true, execArgv, resourceLimits });
}

/**
 * Renders run one at a time in a single worker thread, so a large email
 * never blocks the event loop and rendering uses at most one CPU core. The
 * worker (and MJML's memory) is loaded on first use and released when idle.
 */
export function createRenderPool(options: RenderPoolOptions = {}): RenderPool {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const idleMs = options.idleMs ?? 5 * 60_000;
  const maxQueue = options.maxQueue ?? 20;
  const maxHeapMb = options.maxHeapMb ?? 256;
  const cacheEntries = options.cacheEntries ?? 32;
  const startupMs = options.startupMs ?? 15_000;
  const queueWaitMs = options.queueWaitMs ?? timeoutMs * 3;

  const queue: Job[] = [];
  const cache = new Map<string, RenderResult>();
  const pending = new Map<string, Job>();
  let worker: Worker | null = null;
  let current: { job: Job; id: number; timer: NodeJS.Timeout } | null = null;
  let idleTimer: NodeJS.Timeout | null = null;
  let nextId = 1;
  let renders = 0;
  let closed = false;

  function stopWorker() {
    const w = worker;
    worker = null;
    if (w) {
      w.removeAllListeners();
      void w.terminate();
    }
  }

  function finish(error: Error | null, result?: RenderResult) {
    if (!current) return;
    const { job, timer } = current;
    clearTimeout(timer);
    current = null;
    settle(job, error, result);
    pump();
  }

  function settle(job: Job, error: Error | null, result?: RenderResult) {
    pending.delete(job.key);
    if (error) {
      for (const w of job.waiters) w.reject(error);
      return;
    }
    renders += 1;
    const frozen = deepFreeze(result!);
    if (cacheEntries > 0) {
      cache.set(job.key, frozen);
      if (cache.size > cacheEntries) cache.delete(cache.keys().next().value!);
    }
    for (const w of job.waiters) w.resolve(frozen);
  }

  function startWorker(): Worker {
    const w = spawnWorker(maxHeapMb);
    w.unref();
    w.on('message', (msg: { id: number; ok: boolean; result?: RenderResult; message?: string }) => {
      if (!current || msg.id !== current.id) return;
      finish(
        msg.ok ? null : new RenderPoolError('RENDER_FAILED', msg.message ?? 'Rendering failed'),
        msg.result,
      );
    });
    const crashed = (reason: string) => {
      if (worker !== w) return;
      worker = null;
      finish(new RenderPoolError('RENDER_FAILED', reason));
    };
    w.on('error', (err) => crashed(`The renderer stopped: ${err.message}`));
    w.on('exit', (code) => crashed(`The renderer exited (code ${code})`));
    return w;
  }

  function pump() {
    if (current || closed) return;
    let job = queue.shift();
    // Waiting this long means the caller has likely given up: do not render for nobody.
    while (job && Date.now() - job.queuedAt > queueWaitMs) {
      settle(job, new RenderPoolError('RENDER_BUSY', 'The renderer is busy'));
      job = queue.shift();
    }
    if (!job) {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(stopWorker, idleMs);
      idleTimer.unref();
      return;
    }
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    const fresh = worker === null;
    worker ??= startWorker();
    const id = nextId++;
    const timer = setTimeout(
      () => {
        // A runaway render: replace the worker rather than wait for it.
        stopWorker();
        finish(new RenderPoolError('RENDER_TIMEOUT', 'Rendering took too long'));
      },
      timeoutMs + (fresh ? startupMs : 0),
    );
    current = { job, id, timer };
    worker.postMessage({ id, ...job.request });
  }

  return {
    render(doc, renderOptions = {}) {
      if (closed)
        return Promise.reject(new RenderPoolError('RENDER_CLOSED', 'The renderer is shut down'));
      const { mergeTags, ...rest } = renderOptions;
      const request: Omit<RenderRequest, 'id'> = {
        doc,
        options: { ...rest, ...(mergeTags ? { mergeTags: [...mergeTags].sort() } : {}) },
      };
      const key = createHash('sha256').update(JSON.stringify(request)).digest('hex');
      const hit = cache.get(key);
      if (hit) {
        // Refresh its position: the cache evicts the least recently used.
        cache.delete(key);
        cache.set(key, hit);
        return Promise.resolve(hit);
      }
      const same = pending.get(key);
      if (same) {
        return new Promise<RenderResult>((resolve, reject) => {
          same.waiters.push({ resolve, reject });
        });
      }
      if (queue.length >= maxQueue) {
        return Promise.reject(new RenderPoolError('RENDER_BUSY', 'The renderer is busy'));
      }
      return new Promise<RenderResult>((resolve, reject) => {
        const job: Job = { request, key, queuedAt: Date.now(), waiters: [{ resolve, reject }] };
        pending.set(key, job);
        queue.push(job);
        pump();
      });
    },
    async close() {
      closed = true;
      if (idleTimer) clearTimeout(idleTimer);
      const error = new RenderPoolError('RENDER_CLOSED', 'The renderer is shut down');
      for (const job of queue.splice(0)) settle(job, error);
      if (current) finish(error);
      const w = worker;
      worker = null;
      if (w) {
        w.removeAllListeners();
        await w.terminate();
      }
    },
    stats: () => ({ running: worker !== null, queued: queue.length, cached: cache.size, renders }),
  };
}
