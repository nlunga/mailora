/**
 * Hourly purges added with AUD-037 and the shared rate limits (AUD-228).
 */
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { purgeFinishedInvitations, purgeRateLimitWindows } from '../src/jobs/session-cleanup.js';
import { databaseRateCounter } from '../src/lib/rate-store.js';
import { createTestContext, resetDatabase, type TestContext } from './helpers.js';
import { tenant } from './tenant-helpers.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx.close());
beforeEach(async () => resetDatabase(ctx.owner));

it('deletes invitations finished more than 30 days ago, keeping pending and recent ones (AUD-037)', async () => {
  const t = await tenant(ctx);
  const invite = (email: string, columns: string) =>
    ctx.owner.query(
      `insert into invitations (organisation_id, email, role, expires_at, accepted_at, revoked_at)
       values ($1, $2, 'analyst', ${columns})`,
      [t.orgId, email],
    );
  await invite('pending@example.org', `now() + interval '7 days', null, null`);
  await invite(
    'accepted-old@example.org',
    `now() - interval '40 days', now() - interval '31 days', null`,
  );
  await invite(
    'accepted-new@example.org',
    `now() - interval '40 days', now() - interval '29 days', null`,
  );
  await invite(
    'revoked-old@example.org',
    `now() + interval '7 days', null, now() - interval '31 days'`,
  );
  await invite('expired-old@example.org', `now() - interval '31 days', null, null`);
  await invite('expired-new@example.org', `now() - interval '29 days', null, null`);
  // As the application role, like the worker.
  expect(await purgeFinishedInvitations(ctx.app.db)).toBe(3);
  const left = await ctx.owner.query<{ email: string }>(
    'select email from invitations order by email',
  );
  expect(left.rows.map((r) => r.email)).toEqual([
    'accepted-new@example.org',
    'expired-new@example.org',
    'pending@example.org',
  ]);
  expect(await purgeFinishedInvitations(ctx.app.db)).toBe(0);
});

// An hour's window, so a run that crosses a window boundary is vanishingly rare.
it('counts limits in the database: shared between counters, refused hits not counted, old windows purged', async () => {
  // Two counters with the same scope stand for two API processes.
  const a = databaseRateCounter(ctx.app.db, 'test_scope', 3, 3_600_000);
  const b = databaseRateCounter(ctx.app.db, 'test_scope', 3, 3_600_000);
  const takes = [await a.take('k'), await b.take('k'), await a.take('k'), await b.take('k')];
  expect(takes.map((x) => [x.allowed, x.remaining])).toEqual([
    [true, 2],
    [true, 1],
    [true, 0],
    [false, 0],
  ]);
  expect(takes[3]!.resetMs).toBeGreaterThan(0);
  expect(takes[3]!.resetMs).toBeLessThanOrEqual(3_600_000);
  expect(await a.isOver('k')).toBe(true);
  // Another key, and another scope, have their own windows.
  expect((await a.take('other')).allowed).toBe(true);
  expect(
    (await databaseRateCounter(ctx.app.db, 'test_other', 3, 3_600_000).take('k')).allowed,
  ).toBe(true);
  // The refused hit was not stored; keys are hashed, never kept as given.
  const rows = await ctx.owner.query<{ count: number; key_hash: Buffer }>(
    `select count, key_hash from rate_limit_windows where scope = 'test_scope' order by count desc`,
  );
  expect(rows.rows[0]!.count).toBe(3);
  expect(rows.rows.every((r) => r.key_hash.length === 32)).toBe(true);
  // The application role cannot read the table itself.
  await expect(ctx.database.pool.query('select count(*) from rate_limit_windows')).rejects.toThrow(
    /permission denied/,
  );

  await ctx.owner.query(`update rate_limit_windows set window_start = now() - interval '3 hours'`);
  expect(await purgeRateLimitWindows(ctx.app.db)).toBe(3);
  expect((await a.take('k')).allowed).toBe(true);
});
