import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { createBillingDeps } from '../src/modules/billing/deps.js';
import { FakeBillingProvider, type BillingProvider } from '../src/modules/billing/provider.js';
import type { BillingDeps } from '../src/modules/billing/service.js';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import type { MeResponse } from '@mailora/shared';
import { buildApp, type AppDependencies } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createDatabase, type DatabaseHandle } from '../src/db/client.js';
import { handlePlatformEmail } from '../src/jobs/platform-email.js';
import {
  QUEUES,
  createQueueClient,
  ensureQueues,
  type JobSender,
  type PlatformEmailJob,
} from '../src/jobs/queue.js';
import type { Mailer, OutgoingEmail } from '../src/mail/mailer.js';
import type { PgBoss } from 'pg-boss';

export const ORIGIN = 'http://localhost:5173';
export const COOKIE = 'mailora_session';

export interface TestContext {
  app: FastifyInstance;
  database: DatabaseHandle;
  /** Schema-owner connection for fixtures and assertions that bypass the API. */
  owner: pg.Pool;
  /** Real pg-boss client the app enqueues through (send-only; no worker). */
  jobs: PgBoss;
  /** The billing provider and settings the app uses (ADR-0016). */
  billing: BillingDeps;
  close: () => Promise<void>;
}

export async function createTestContext(
  env: Record<string, string> = {},
  deps: Pick<AppDependencies, 'webhooks' | 'images' | 'countryLookup'> & {
    billingProvider?: BillingProvider;
  } = {},
): Promise<TestContext> {
  // High default so suites are not throttled; the rate-limit test lowers it explicitly.
  // Image files go to a fresh temporary directory per context (ADR-0022).
  const config = loadConfig({
    AUTH_RATE_LIMIT_PER_MINUTE: '10000',
    ...process.env,
    IMAGE_STORAGE_DIR: mkdtempSync(path.join(os.tmpdir(), 'mailora-images-')),
    EXPORT_STORAGE_DIR: mkdtempSync(path.join(os.tmpdir(), 'mailora-exports-')),
    ...env,
  });
  const database = createDatabase({
    connectionString: config.DATABASE_URL,
    max: 4,
    statementTimeoutMs: 5_000,
  });
  const jobs = createQueueClient({
    connectionString: config.DATABASE_URL,
    max: 1,
    instanceName: 'test-api',
    schedule: false,
    supervise: false,
  });
  await jobs.start();
  await ensureQueues(jobs);
  const silent = { warn: () => {}, error: () => {} };
  const billing = createBillingDeps(config, {
    jobs: jobs as unknown as JobSender,
    log: silent,
    provider: deps.billingProvider ?? new FakeBillingProvider(config.appOrigin),
  });
  const app = await buildApp({
    config,
    db: database.db,
    pool: database.pool,
    jobs,
    webhooks: deps.webhooks,
    billing,
    images: deps.images,
    countryLookup: deps.countryLookup,
  });
  const owner = new pg.Pool({ connectionString: process.env.DATABASE_MIGRATION_URL, max: 2 });
  return {
    app,
    database,
    owner,
    jobs,
    billing,
    close: async () => {
      await app.close();
      await jobs.stop({ graceful: false, close: true });
      await database.close();
      await owner.end();
    },
  };
}

export async function resetDatabase(owner: pg.Pool): Promise<void> {
  await owner.query(
    'TRUNCATE audit_logs, sessions, memberships, organisations, users, form_confirmation_limits, billing_events, storage_deletions, automation_step_retention, rate_limit_windows RESTART IDENTITY CASCADE',
  );
  // Queued jobs from earlier tests (pgboss.job is partitioned per queue; TRUNCATE covers all).
  await owner.query('TRUNCATE pgboss.job');
}

let counter = 0;
export function uniqueEmail(prefix = 'user'): string {
  counter += 1;
  return `${prefix}.${Date.now()}.${counter}@example.test`;
}

export const STRONG_PASSWORD = 'a-long-enough-passphrase';

export function sessionCookie(res: LightMyRequestResponse): string {
  const cookie = res.cookies.find((c) => c.name === COOKIE);
  if (!cookie) throw new Error(`No ${COOKIE} cookie in response (status ${res.statusCode})`);
  return cookie.value;
}

export async function register(
  app: FastifyInstance,
  overrides: Partial<{
    name: string;
    email: string;
    password: string;
    organisationName: string;
  }> = {},
): Promise<{ cookie: string; me: MeResponse; email: string }> {
  const email = overrides.email ?? uniqueEmail();
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    headers: { origin: ORIGIN },
    payload: {
      name: overrides.name ?? 'Test User',
      email,
      password: overrides.password ?? STRONG_PASSWORD,
      organisationName: overrides.organisationName ?? 'Test Organisation',
    },
  });
  if (res.statusCode !== 201) throw new Error(`register failed: ${res.statusCode} ${res.body}`);
  return { cookie: sessionCookie(res), me: res.json<MeResponse>(), email };
}

/** Authenticated request helper; adds the session cookie and same-origin header. */
export function as(app: FastifyInstance, cookie: string) {
  return (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({
      method,
      url,
      headers: { origin: ORIGIN },
      cookies: { [COOKIE]: cookie },
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });
}

/** In-memory mailer for tests that only need the rendered message. */
export class MemoryMailer implements Mailer {
  readonly sent: OutgoingEmail[] = [];
  async send(email: OutgoingEmail) {
    this.sent.push(email);
    return { messageId: `mem-${this.sent.length}` };
  }
  close() {}
  /** Token from the newest email to `address` that links to `path`. */
  token(address: string, path: string): string {
    const email = this.to(address)
      .reverse()
      .find((m) => m.text.includes(`${path}?token=`));
    if (!email) throw new Error(`No email to ${address} links to ${path}`);
    return linkToken(email, path);
  }
  to(address: string): OutgoingEmail[] {
    return this.sent.filter((m) => m.to === address);
  }
  last(address: string): OutgoingEmail {
    const list = this.to(address);
    const email = list[list.length - 1];
    if (!email) throw new Error(`No email sent to ${address}`);
    return email;
  }
}

/**
 * Process every queued platform email job synchronously with the real handler,
 * the way the worker would. Returns the number of jobs processed.
 */
export async function deliverQueuedEmails(ctx: TestContext, mailer: Mailer): Promise<number> {
  let processed = 0;
  for (;;) {
    const jobs = await ctx.jobs.fetch<PlatformEmailJob>(QUEUES.platformEmail.name, {
      batchSize: 20,
    });
    if (jobs.length === 0) return processed;
    for (const job of jobs) {
      await handlePlatformEmail(
        {
          db: ctx.database.db,
          mailer,
          appOrigin: ORIGIN,
          jobs: ctx.jobs as unknown as JobSender,
        },
        job.data,
      );
      await ctx.jobs.complete(QUEUES.platformEmail.name, job.id);
      processed += 1;
    }
  }
}

/** The `token` query parameter of the first link to `path` in an email's text part. */
export function linkToken(email: { text: string }, path: string): string {
  const match = email.text.match(new RegExp(`https?://\\S+${path}\\?token=([A-Za-z0-9_%-]+)`));
  if (!match?.[1]) throw new Error(`No ${path} link in email`);
  return decodeURIComponent(match[1]);
}
