import { testWorkerDomains } from './domain-fixtures.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pino } from 'pino';
import type { PgBoss } from 'pg-boss';
import { createDatabase, type DatabaseHandle } from '../src/db/client.js';
import { QUEUES, createQueueClient } from '../src/jobs/queue.js';
import { purgeExpiredSessions } from '../src/jobs/session-cleanup.js';
import { createMailer } from '../src/mail/mailer.js';
import { startWorker, type WorkerHandle } from '../src/jobs/worker.js';
import { createTestContext, register, resetDatabase, type TestContext } from './helpers.js';

let ctx: TestContext;
let jobsDb: DatabaseHandle;
beforeAll(async () => {
  ctx = await createTestContext();
  jobsDb = createDatabase({
    connectionString: process.env.DATABASE_URL!,
    max: 2,
    statementTimeoutMs: 10_000,
  });
});
afterAll(async () => {
  await jobsDb.close();
  await ctx.close();
});
beforeEach(async () => resetDatabase(ctx.owner));

/** Create `n` sessions for one user, then backdate some expiries. */
async function seedSessions(): Promise<{ userId: string }> {
  const { me } = await register(ctx.app);
  const userId = me.user.id;
  await ctx.owner.query(
    `INSERT INTO sessions (id, user_id, expires_at, absolute_expires_at)
     SELECT 'idle-' || g, $1::uuid, now() - interval '1 minute', now() + interval '1 day'
       FROM generate_series(1, 7) g
     UNION ALL
     SELECT 'absolute-' || g, $1::uuid, now() + interval '1 day', now() - interval '1 minute'
       FROM generate_series(1, 5) g
     UNION ALL
     SELECT 'valid-' || g, $1::uuid, now() + interval '1 day', now() + interval '2 days'
       FROM generate_series(1, 3) g`,
    [userId],
  );
  return { userId };
}

async function countSessions(prefix: string): Promise<number> {
  const { rows } = await ctx.owner.query(
    'SELECT count(*)::int AS n FROM sessions WHERE id LIKE $1',
    [`${prefix}%`],
  );
  return rows[0].n;
}

describe('purgeExpiredSessions (runs as the application role)', () => {
  it('deletes idle-expired and absolutely-expired sessions only', async () => {
    await seedSessions();
    const result = await purgeExpiredSessions(jobsDb.db);
    expect(result).toEqual({ deleted: 12, batches: 1, truncated: false });
    expect(await countSessions('idle-')).toBe(0);
    expect(await countSessions('absolute-')).toBe(0);
    expect(await countSessions('valid-')).toBe(3);
    // The registration's own live session survives too.
    const { rows } = await ctx.owner.query('SELECT count(*)::int AS n FROM sessions');
    expect(rows[0].n).toBe(4);
  });

  it('works in bounded batches and reports when it stopped early', async () => {
    await seedSessions();
    const partial = await purgeExpiredSessions(jobsDb.db, { batchSize: 5, maxBatches: 2 });
    expect(partial).toEqual({ deleted: 10, batches: 2, truncated: true });
    const rest = await purgeExpiredSessions(jobsDb.db, { batchSize: 5, maxBatches: 2 });
    expect(rest).toEqual({ deleted: 2, batches: 1, truncated: false });
  });

  it('is idempotent', async () => {
    await seedSessions();
    await purgeExpiredSessions(jobsDb.db);
    expect(await purgeExpiredSessions(jobsDb.db)).toEqual({
      deleted: 0,
      batches: 1,
      truncated: false,
    });
  });
});

describe('job queue installation', () => {
  let boss: PgBoss;
  beforeAll(async () => {
    boss = createQueueClient({
      connectionString: process.env.DATABASE_URL!,
      max: 1,
      instanceName: 'test-inspector',
      schedule: false,
      supervise: false,
    });
    await boss.start();
  });
  afterAll(async () => boss.stop({ graceful: false, close: true }));

  it('matches the schema this pg-boss version expects (a new migration is needed if not)', async () => {
    const report = await boss.detectSchemaDrift();
    expect(report.missingTables).toEqual([]);
    expect(report.missingFunctions).toEqual([]);
    expect(report.ok).toBe(true);
  });
});

describe('worker', () => {
  let worker: WorkerHandle;
  beforeAll(async () => {
    worker = await startWorker({
      domains: testWorkerDomains,
      connectionString: process.env.DATABASE_URL!,
      queuePoolMax: 2,
      pollingIntervalSeconds: 0.5,
      db: jobsDb.db,
      logger: pino({ level: 'silent' }),
      mailer: createMailer({ kind: 'log', from: 'test@localhost' }, pino({ level: 'silent' })),
      appOrigin: 'http://localhost:5173',
      schedule: false,
    });
  });
  afterAll(async () => worker.stop(5));

  it('runs as the restricted role and processes a cleanup job end to end', async () => {
    await seedSessions();
    const jobId = await worker.boss.send(QUEUES.sessionCleanup.name, {});
    expect(jobId).toBeTruthy();

    const deadline = Date.now() + 15_000;
    let state: string | undefined;
    while (Date.now() < deadline) {
      const [job] = await worker.boss.findJobs(QUEUES.sessionCleanup.name, { id: jobId! });
      state = job?.state;
      if (state === 'completed' || state === 'failed') break;
      await new Promise((r) => setTimeout(r, 250));
    }
    expect(state).toBe('completed');
    expect(await countSessions('idle-')).toBe(0);
    expect(await countSessions('valid-')).toBe(3);
  });

  it('created its queue with the configured retry policy', async () => {
    const queue = await worker.boss.getQueue(QUEUES.sessionCleanup.name);
    expect(queue).toMatchObject({ retryLimit: 3, retryBackoff: true });
  });
});
