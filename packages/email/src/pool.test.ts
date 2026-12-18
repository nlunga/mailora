import { afterEach, describe, expect, it } from 'vitest';
import { emailDocumentSchema, starterDocument } from '@mailora/shared';
import { createRenderPool, RenderPoolError, type RenderPool } from './pool.js';

const doc = emailDocumentSchema.parse(starterDocument());
let pool: RenderPool | undefined;
afterEach(async () => pool?.close());

describe('render pool', () => {
  it('renders off the main thread and caches identical renders', async () => {
    pool = createRenderPool();
    const first = await pool.render(doc, { title: 'A' });
    const again = await pool.render(doc, { title: 'A' });
    expect(again).toBe(first);
    expect(pool.stats()).toMatchObject({ running: true, renders: 1, cached: 1 });
    await pool.render(doc, { title: 'B' });
    expect(pool.stats().renders).toBe(2);
  });

  it('refuses work beyond the queue limit', async () => {
    pool = createRenderPool({ maxQueue: 1, cacheEntries: 0 });
    const results = await Promise.allSettled([
      pool.render(doc),
      pool.render(doc, { title: '2' }),
      pool.render(doc, { title: '3' }),
    ]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled', 'rejected']);
    expect((results[2] as PromiseRejectedResult).reason).toMatchObject({ code: 'RENDER_BUSY' });
  });

  it('abandons a render that takes too long, then recovers with a new worker', async () => {
    pool = createRenderPool({ timeoutMs: 1, startupMs: 0 });
    await expect(pool.render(doc)).rejects.toMatchObject({ code: 'RENDER_TIMEOUT' });
    expect(pool.stats().running).toBe(false);
    await pool.close();
    pool = createRenderPool({ timeoutMs: 20_000 });
    await expect(pool.render(doc)).resolves.toMatchObject({ sizeBytes: expect.any(Number) });
  });

  it('gives the render that starts a worker extra time to load', async () => {
    pool = createRenderPool({ timeoutMs: 300, startupMs: 30_000, cacheEntries: 0 });
    await expect(pool.render(doc)).resolves.toMatchObject({ sizeBytes: expect.any(Number) });
    // Warm renders fit in the normal timeout.
    await expect(pool.render(doc, { title: 'warm' })).resolves.toBeDefined();
  });

  it('shares one render between identical concurrent requests and freezes results', async () => {
    pool = createRenderPool();
    const [a, b] = await Promise.all([
      pool.render(doc, { title: 'same' }),
      pool.render(doc, { title: 'same' }),
    ]);
    expect(a).toBe(b);
    expect(pool.stats().renders).toBe(1);
    expect(Object.isFrozen(a) && Object.isFrozen(a.issues) && Object.isFrozen(a.merge.fields)).toBe(
      true,
    );
  });

  it('refuses renders that waited in the queue too long', async () => {
    pool = createRenderPool({ queueWaitMs: 0, cacheEntries: 0 });
    // Both expectations are attached up front: under load the second render
    // can be refused before the first resolves.
    const first = expect(pool.render(doc)).resolves.toBeDefined();
    const second = expect(pool.render(doc, { title: 'late' })).rejects.toMatchObject({
      code: 'RENDER_BUSY',
    });
    await Promise.all([first, second]);
  });

  it('stops the worker when idle and starts it again on demand', async () => {
    pool = createRenderPool({ idleMs: 50, cacheEntries: 0 });
    await pool.render(doc);
    expect(pool.stats().running).toBe(true);
    await new Promise((r) => setTimeout(r, 200));
    expect(pool.stats().running).toBe(false);
    await pool.render(doc);
    expect(pool.stats()).toMatchObject({ running: true, renders: 2 });
  });

  it('rejects pending work when closed', async () => {
    pool = createRenderPool();
    const pending = expect(pool.render(doc)).rejects.toBeInstanceOf(RenderPoolError);
    await pool.close();
    await pending;
    await expect(pool.render(doc)).rejects.toMatchObject({ code: 'RENDER_CLOSED' });
  });
});
