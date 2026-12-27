import { testWorkerDomains } from './domain-fixtures.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import pino from 'pino';
import type { MeResponse } from '@mailora/shared';
import { checkRestrictedRole } from '../src/db/role-check.js';
import { EmailDeliveryError, handlePlatformEmail } from '../src/jobs/platform-email.js';
import { purgeStaleUserTokens } from '../src/jobs/session-cleanup.js';
import { startWorker } from '../src/jobs/worker.js';
import { createMailer } from '../src/mail/mailer.js';
import { MailCatcher } from './mail-catcher.js';
import {
  COOKIE,
  MemoryMailer,
  ORIGIN,
  STRONG_PASSWORD,
  as,
  createTestContext,
  deliverQueuedEmails,
  linkToken,
  register,
  resetDatabase,
  sessionCookie,
  type TestContext,
} from './helpers.js';

let ctx: TestContext;
let mailer: MemoryMailer;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx.close());
beforeEach(async () => {
  await resetDatabase(ctx.owner);
  mailer = new MemoryMailer();
});

const post = (url: string, payload: Record<string, unknown>) =>
  ctx.app.inject({ method: 'POST', url, headers: { origin: ORIGIN }, payload });

const login = (email: string, password: string) => post('/api/auth/login', { email, password });

describe('email verification', () => {
  it('emails a verification link on registration that verifies the account once', async () => {
    const { cookie, email, me } = await register(ctx.app);
    expect(me.user.emailVerified).toBe(false);

    expect(await deliverQueuedEmails(ctx, mailer)).toBe(1);
    const message = mailer.last(email);
    expect(message.subject).toBe('Verify your email address');
    const token = linkToken(message, '/verify-email');

    const res = await post('/api/auth/verify-email', { token });
    expect(res.statusCode).toBe(200);
    const after = await as(ctx.app, cookie)('GET', '/api/auth/me');
    expect(after.json<MeResponse>().user.emailVerified).toBe(true);

    const reuse = await post('/api/auth/verify-email', { token });
    expect(reuse.statusCode).toBe(400);
    expect(reuse.json().error.code).toBe('TOKEN_INVALID');
  });

  it('rejects unknown and expired verification tokens', async () => {
    const { email } = await register(ctx.app);
    await deliverQueuedEmails(ctx, mailer);
    const token = mailer.token(email, '/verify-email');

    const unknown = await post('/api/auth/verify-email', { token: 'x'.repeat(43) });
    expect(unknown.statusCode).toBe(400);

    await ctx.owner.query(`update user_tokens set expires_at = now() - interval '1 second'`);
    const expired = await post('/api/auth/verify-email', { token });
    expect(expired.statusCode).toBe(400);
    expect(expired.json().error.code).toBe('TOKEN_INVALID');
  });

  it('stores only a hash of the token and keeps personal data out of the job queue', async () => {
    const { email } = await register(ctx.app);
    const jobs = await ctx.owner.query<{ data: unknown }>(
      `select data from pgboss.job where name = 'email.platform'`,
    );
    expect(jobs.rows).toHaveLength(1);
    const payload = JSON.stringify(jobs.rows[0]!.data);
    expect(payload).not.toContain(email);
    expect(Object.keys(jobs.rows[0]!.data as object).sort()).toEqual(['kind', 'userId']);

    await deliverQueuedEmails(ctx, mailer);
    const token = mailer.token(email, '/verify-email');
    const stored = await ctx.owner.query<{ token_hash: string }>(
      'select token_hash from user_tokens',
    );
    expect(stored.rows).toHaveLength(1);
    expect(stored.rows[0]!.token_hash).not.toBe(token);
    expect(stored.rows[0]!.token_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('invalidates the earlier link when a new one is requested', async () => {
    const { cookie, email } = await register(ctx.app);
    await deliverQueuedEmails(ctx, mailer);
    const first = mailer.token(email, '/verify-email');

    const resend = await as(ctx.app, cookie)('POST', '/api/auth/verify-email/resend');
    expect(resend.statusCode).toBe(202);
    await deliverQueuedEmails(ctx, mailer);
    const second = mailer.token(email, '/verify-email');
    expect(second).not.toBe(first);

    expect((await post('/api/auth/verify-email', { token: first })).statusCode).toBe(400);
    expect((await post('/api/auth/verify-email', { token: second })).statusCode).toBe(200);
  });

  it('does not send another email once verified', async () => {
    const { cookie, email } = await register(ctx.app);
    await deliverQueuedEmails(ctx, mailer);
    await post('/api/auth/verify-email', { token: mailer.token(email, '/verify-email') });
    const res = await as(ctx.app, cookie)('POST', '/api/auth/verify-email/resend');
    expect(res.json().status).toBe('already_verified');
    expect(await deliverQueuedEmails(ctx, mailer)).toBe(0);
  });

  it('requires a session to resend', async () => {
    const res = await post('/api/auth/verify-email/resend', {});
    expect(res.statusCode).toBe(401);
  });
});

describe('password reset', () => {
  async function requestReset(email: string) {
    const res = await post('/api/auth/password-reset/request', { email });
    expect(res.statusCode).toBe(202);
    await deliverQueuedEmails(ctx, mailer);
    return mailer.token(email, '/reset-password');
  }

  it('gives the same response for unknown accounts and sends nothing', async () => {
    const known = await register(ctx.app);
    await deliverQueuedEmails(ctx, mailer);
    mailer.sent.length = 0;

    const a = await post('/api/auth/password-reset/request', { email: known.email });
    const b = await post('/api/auth/password-reset/request', { email: 'nobody@example.test' });
    expect(a.statusCode).toBe(b.statusCode);
    expect(a.json()).toEqual(b.json());
    await deliverQueuedEmails(ctx, mailer);
    expect(mailer.sent.map((m) => m.to)).toEqual([known.email]);
  });

  it('changes the password, signs out every session and voids the link', async () => {
    const { cookie, email } = await register(ctx.app);
    const second = sessionCookie(await login(email, STRONG_PASSWORD));
    const token = await requestReset(email);
    const newPassword = 'a-different-long-passphrase';

    const res = await post('/api/auth/password-reset/confirm', { token, password: newPassword });
    expect(res.statusCode).toBe(200);
    expect(res.cookies.find((c) => c.name === COOKIE)?.value).toBe('');

    for (const c of [cookie, second]) {
      expect((await as(ctx.app, c)('GET', '/api/auth/me')).statusCode).toBe(401);
    }
    expect((await login(email, STRONG_PASSWORD)).statusCode).toBe(401);
    expect((await login(email, newPassword)).statusCode).toBe(200);

    const reuse = await post('/api/auth/password-reset/confirm', { token, password: newPassword });
    expect(reuse.statusCode).toBe(400);

    await deliverQueuedEmails(ctx, mailer);
    expect(mailer.last(email).subject).toBe('Your Mailora password was changed');
    const audit = await ctx.owner.query(
      `select 1 from audit_logs where action = 'auth.password_reset'`,
    );
    expect(audit.rowCount).toBe(1);
  });

  it('accepts only the newest link', async () => {
    const { email } = await register(ctx.app);
    const first = await requestReset(email);
    const second = await requestReset(email);
    const stale = await post('/api/auth/password-reset/confirm', {
      token: first,
      password: 'new-passphrase-123',
    });
    expect(stale.statusCode).toBe(400);
    const fresh = await post('/api/auth/password-reset/confirm', {
      token: second,
      password: 'new-passphrase-123',
    });
    expect(fresh.statusCode).toBe(200);
  });

  it('rejects an expired link', async () => {
    const { email } = await register(ctx.app);
    const token = await requestReset(email);
    await ctx.owner.query(
      `update user_tokens set expires_at = now() - interval '1 second' where purpose = 'password_reset'`,
    );
    const res = await post('/api/auth/password-reset/confirm', {
      token,
      password: 'new-passphrase-123',
    });
    expect(res.statusCode).toBe(400);
    expect((await login(email, STRONG_PASSWORD)).statusCode).toBe(200);
  });

  it('cannot redeem a verification token as a reset token', async () => {
    const { email } = await register(ctx.app);
    await deliverQueuedEmails(ctx, mailer);
    const verifyToken = mailer.token(email, '/verify-email');
    const res = await post('/api/auth/password-reset/confirm', {
      token: verifyToken,
      password: 'new-passphrase-123',
    });
    expect(res.statusCode).toBe(400);
  });

  it('enforces the password policy on the new password', async () => {
    const { email } = await register(ctx.app);
    const token = await requestReset(email);
    const res = await post('/api/auth/password-reset/confirm', { token, password: 'short' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.fieldErrors.password).toBeDefined();
  });

  it('does not let a third party use up the account owner’s reset quota', async () => {
    const { email } = await register(ctx.app);
    await deliverQueuedEmails(ctx, mailer);
    mailer.sent.length = 0;
    const from = (ip: string) =>
      ctx.app.inject({
        method: 'POST',
        url: '/api/auth/password-reset/request',
        headers: { origin: ORIGIN },
        payload: { email },
        remoteAddress: ip,
      });
    for (let i = 0; i < 5; i += 1) expect((await from('203.0.113.9')).statusCode).toBe(202);
    expect((await from('198.51.100.7')).statusCode).toBe(202);
    await deliverQueuedEmails(ctx, mailer);
    // 3 from the attacker's address, and the owner's own request still goes out.
    expect(mailer.to(email)).toHaveLength(4);
  });

  it('caps reset emails per account across many requesters', async () => {
    const { email } = await register(ctx.app);
    await deliverQueuedEmails(ctx, mailer);
    mailer.sent.length = 0;
    for (let i = 0; i < 15; i += 1) {
      await ctx.app.inject({
        method: 'POST',
        url: '/api/auth/password-reset/request',
        headers: { origin: ORIGIN },
        payload: { email },
        remoteAddress: `192.0.2.${i + 1}`,
      });
    }
    await deliverQueuedEmails(ctx, mailer);
    expect(mailer.to(email)).toHaveLength(10);
  });

  it('limits reset emails per account without changing the response', async () => {
    const { email } = await register(ctx.app);
    await deliverQueuedEmails(ctx, mailer);
    mailer.sent.length = 0;
    for (let i = 0; i < 5; i += 1) {
      const res = await post('/api/auth/password-reset/request', { email });
      expect(res.statusCode).toBe(202);
    }
    await deliverQueuedEmails(ctx, mailer);
    expect(mailer.to(email)).toHaveLength(3);
  });
});

describe('platform email failures', () => {
  it('stores only non-identifying details when delivery fails', async () => {
    const { email, me } = await register(ctx.app);
    const failing = {
      async send() {
        throw Object.assign(new Error(`550 5.1.1 <${email}>: Recipient address rejected`), {
          code: 'EENVELOPE',
          responseCode: 550,
        });
      },
      close() {},
    };
    const error = await handlePlatformEmail(
      { db: ctx.database.db, mailer: failing, appOrigin: ORIGIN },
      { kind: 'verify-email', userId: me.user.id },
    ).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(EmailDeliveryError);
    expect(String((error as Error).message)).toBe('Email delivery failed (EENVELOPE 550)');
    expect(JSON.stringify(error)).not.toContain(email);
  });

  it('purges used and expired tokens but keeps live ones', async () => {
    const a = await register(ctx.app);
    const b = await register(ctx.app);
    await deliverQueuedEmails(ctx, mailer);
    await post('/api/auth/verify-email', { token: mailer.token(a.email, '/verify-email') });
    await ctx.owner.query(
      `insert into user_tokens (user_id, purpose, token_hash, expires_at)
       values ($1, 'password_reset', 'expired-hash', now() - interval '1 minute')`,
      [b.me.user.id],
    );
    const result = await purgeStaleUserTokens(ctx.database.db);
    expect(result).toEqual({ deleted: 2, batches: 1, truncated: false });
    const left = await ctx.owner.query<{ user_id: string }>('select user_id from user_tokens');
    expect(left.rows).toEqual([{ user_id: b.me.user.id }]);
  });
});

describe('credential isolation (AUD-022)', () => {
  it('denies the application role direct access to password hashes', async () => {
    await register(ctx.app);
    const app = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await app.connect();
    try {
      await expect(app.query('select password_hash from users')).rejects.toThrow(
        /permission denied/,
      );
      await expect(app.query('select * from users')).rejects.toThrow(/permission denied/);
      const ok = await app.query('select id, email, name from users');
      expect(ok.rowCount).toBe(1);
      // The narrow lookup returns at most one row, only for an exact email.
      const none = await app.query(`select * from app_credentials_for_email('%')`);
      expect(none.rowCount).toBe(0);
    } finally {
      await app.end();
    }
  });
});

describe('startup role check (AUD-022 drift)', () => {
  const COLUMNS =
    'id, email, name, email_verified_at, created_at, updated_at, locked_at, pending_email, pending_email_expires_at, mfa_enabled_at';

  it('accepts the restricted application role', async () => {
    expect(await checkRestrictedRole(ctx.database.pool)).toBeNull();
  });

  it('flags an application role that can read password hashes again', async () => {
    await ctx.owner.query('GRANT SELECT ON users TO mailora_app');
    try {
      expect(await checkRestrictedRole(ctx.database.pool)).toMatch(/password_hash/);
    } finally {
      await ctx.owner.query('REVOKE SELECT ON users FROM mailora_app');
      await ctx.owner.query(`GRANT SELECT (${COLUMNS}) ON users TO mailora_app`);
    }
    expect(await checkRestrictedRole(ctx.database.pool)).toBeNull();
  });

  it('flags an application role that can lock users or reach admin tables (ADR-0017)', async () => {
    await ctx.owner.query('GRANT UPDATE ON users TO mailora_app');
    try {
      expect(await checkRestrictedRole(ctx.database.pool)).toMatch(/locked_at/);
    } finally {
      await ctx.owner.query('REVOKE UPDATE ON users FROM mailora_app');
      await ctx.owner.query(
        'GRANT UPDATE (email, name, password_hash, email_verified_at, updated_at, pending_email, pending_email_expires_at) ON users TO mailora_app',
      );
    }
    await ctx.owner.query('GRANT SELECT ON platform_admins TO mailora_app');
    try {
      expect(await checkRestrictedRole(ctx.database.pool)).toMatch(/platform_admins/);
      // Even with the grant, row-level security without a policy shows nothing.
      const seen = await ctx.database.pool.query('select count(*)::int as n from platform_admins');
      expect(seen.rows[0].n).toBe(0);
    } finally {
      await ctx.owner.query('REVOKE ALL ON platform_admins FROM mailora_app');
    }
    expect(await checkRestrictedRole(ctx.database.pool)).toBeNull();
  });

  it('flags an application role that can suspend organisations or run admin helpers', async () => {
    await ctx.owner.query('GRANT UPDATE ON organisations TO mailora_app');
    try {
      expect(await checkRestrictedRole(ctx.database.pool)).toMatch(/organisations\.status/);
    } finally {
      await ctx.owner.query('REVOKE UPDATE ON organisations FROM mailora_app');
      await ctx.owner.query(
        'GRANT UPDATE (name, slug, updated_at, require_mfa, soft_bounce_limit) ON organisations TO mailora_app',
      );
    }
    for (const fn of ['admin_hotp(bytea, bigint)', 'admin_audit_user(uuid, text, text, jsonb)']) {
      await ctx.owner.query(`GRANT EXECUTE ON FUNCTION ${fn} TO mailora_app`);
      try {
        expect(await checkRestrictedRole(ctx.database.pool), fn).toMatch(
          /internal admin functions/,
        );
      } finally {
        await ctx.owner.query(`REVOKE EXECUTE ON FUNCTION ${fn} FROM mailora_app`);
      }
    }
    expect(await checkRestrictedRole(ctx.database.pool)).toBeNull();
  });

  it('flags a role that bypasses RLS', async () => {
    expect(await checkRestrictedRole(ctx.owner)).toMatch(/bypasses row-level security/);
  });

  it('does not let PUBLIC execute the SECURITY DEFINER functions', async () => {
    const { rows } = await ctx.owner.query<{ name: string; public_exec: boolean }>(
      `select p.proname as name, has_function_privilege('public', p.oid, 'EXECUTE') as public_exec
         from pg_proc p where p.proname in ('app_credentials_for_email', 'app_invitation_by_token_hash')`,
    );
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => !r.public_exec)).toBe(true);
  });
});

describe('platform email delivery through the worker and SMTP', () => {
  it('delivers the verification email over SMTP via the queue', async () => {
    const catcher = new MailCatcher();
    await catcher.start();
    const logger = pino({ level: 'silent' });
    const smtpMailer = createMailer(
      {
        kind: 'smtp',
        from: 'Mailora <no-reply@example.test>',
        host: '127.0.0.1',
        port: catcher.port,
        secure: false,
      },
      logger,
    );
    const worker = await startWorker({
      domains: testWorkerDomains,
      connectionString: process.env.DATABASE_URL!,
      queuePoolMax: 2,
      pollingIntervalSeconds: 0.5,
      db: ctx.database.db,
      logger,
      mailer: smtpMailer,
      appOrigin: ORIGIN,
      schedule: false,
    });
    try {
      const { email } = await register(ctx.app);
      const message = await catcher.waitFor(email);
      expect(message.from).toBe('no-reply@example.test');
      expect(message.subject).toBe('Verify your email address');
      expect(message.html).toContain('Verify email address');
      const token = linkToken(message, '/verify-email');
      expect((await post('/api/auth/verify-email', { token })).statusCode).toBe(200);
    } finally {
      await worker.stop(5);
      // The pooled SMTP connection must close before the server can.
      smtpMailer.close();
      await catcher.stop();
    }
  }, 30_000);
});
