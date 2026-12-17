import pg from 'pg';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import type { MeResponse } from '@mailora/shared';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createDatabase, type DatabaseHandle } from '../src/db/client.js';

export const ORIGIN = 'http://localhost:5173';
export const COOKIE = 'mailora_session';

export interface TestContext {
  app: FastifyInstance;
  database: DatabaseHandle;
  /** Schema-owner connection for fixtures and assertions that bypass the API. */
  owner: pg.Pool;
  close: () => Promise<void>;
}

export async function createTestContext(env: Record<string, string> = {}): Promise<TestContext> {
  // High default so suites are not throttled; the rate-limit test lowers it explicitly.
  const config = loadConfig({ AUTH_RATE_LIMIT_PER_MINUTE: '10000', ...process.env, ...env });
  const database = createDatabase({
    connectionString: config.DATABASE_URL,
    max: 4,
    statementTimeoutMs: 5_000,
  });
  const app = await buildApp({ config, db: database.db, pool: database.pool });
  const owner = new pg.Pool({ connectionString: process.env.DATABASE_MIGRATION_URL, max: 2 });
  return {
    app,
    database,
    owner,
    close: async () => {
      await app.close();
      await database.close();
      await owner.end();
    },
  };
}

export async function resetDatabase(owner: pg.Pool): Promise<void> {
  await owner.query(
    'TRUNCATE audit_logs, sessions, memberships, organisations, users RESTART IDENTITY CASCADE',
  );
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
  return (method: 'GET' | 'POST', url: string, payload?: unknown) =>
    app.inject({
      method,
      url,
      headers: { origin: ORIGIN },
      cookies: { [COOKIE]: cookie },
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });
}
