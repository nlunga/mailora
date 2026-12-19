import { describe, expect, it } from 'vitest';
import { createRateLimiter } from './delivery.js';

describe('delivery rate limiter', () => {
  it('spaces sends evenly at the configured rate, without bursts', async () => {
    let now = 1_000_000;
    const waits: number[] = [];
    const limiter = createRateLimiter(
      4,
      () => now,
      async (ms) => {
        waits.push(ms);
        now += ms;
      },
    );
    for (let i = 0; i < 5; i++) await limiter.take();
    expect(waits).toEqual([250, 250, 250, 250]);
    // After an idle spell there is no saved-up burst beyond one slot.
    now += 10_000;
    await limiter.take();
    await limiter.take();
    expect(waits.slice(4)).toEqual([250]);
  });

  it('shares the rate between concurrent callers', async () => {
    let now = 0;
    const limiter = createRateLimiter(
      10,
      () => now,
      async (ms) => {
        now += ms;
      },
    );
    const slots: number[] = [];
    await Promise.all(
      Array.from({ length: 3 }, async () => {
        await limiter.take();
        slots.push(now);
      }),
    );
    expect(Math.max(...slots)).toBeGreaterThanOrEqual(200);
  });
});
