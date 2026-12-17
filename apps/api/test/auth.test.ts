import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PERMISSIONS, type MeResponse } from '@mailora/shared';
import {
  COOKIE,
  ORIGIN,
  STRONG_PASSWORD,
  as,
  createTestContext,
  register,
  resetDatabase,
  sessionCookie,
  uniqueEmail,
  type TestContext,
} from './helpers.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx.close());
beforeEach(async () => resetDatabase(ctx.owner));

const login = (email: string, password: string, cookie?: string) =>
  ctx.app.inject({
    method: 'POST',
    url: '/api/auth/login',
    headers: { origin: ORIGIN },
    payload: { email, password },
    ...(cookie ? { cookies: { [COOKIE]: cookie } } : {}),
  });

describe('registration', () => {
  it('creates the user, an owned organisation and a signed-in session', async () => {
    const email = uniqueEmail();
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { origin: ORIGIN },
      payload: {
        name: 'Ada Lovelace',
        email: email.toUpperCase(),
        password: STRONG_PASSWORD,
        organisationName: 'Analytical Engines',
      },
    });
    expect(res.statusCode).toBe(201);

    const cookie = res.cookies.find((c) => c.name === COOKIE);
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.sameSite).toBe('Lax');
    expect(cookie?.path).toBe('/');

    const me = res.json<MeResponse>();
    expect(me.user.email).toBe(email);
    expect(me.user.emailVerified).toBe(false);
    expect(me.organisations).toHaveLength(1);
    expect(me.activeOrganisation?.name).toBe('Analytical Engines');
    expect(me.activeOrganisation?.role).toBe('owner');
    expect(me.activeOrganisation?.permissions).toEqual([...PERMISSIONS]);
  });

  it('stores an Argon2id hash, never the password', async () => {
    const { email } = await register(ctx.app);
    const { rows } = await ctx.owner.query('SELECT password_hash FROM users WHERE email = $1', [
      email,
    ]);
    expect(rows[0].password_hash).toMatch(/^\$argon2id\$/);
    expect(rows[0].password_hash).not.toContain(STRONG_PASSWORD);
  });

  it('stores only a hash of the session token', async () => {
    const { cookie } = await register(ctx.app);
    const { rows } = await ctx.owner.query('SELECT id FROM sessions');
    expect(rows).toHaveLength(1);
    expect(rows[0].id).not.toBe(cookie);
    expect(rows[0].id).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rejects a duplicate email with a field error', async () => {
    const { email } = await register(ctx.app);
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { origin: ORIGIN },
      payload: { name: 'X', email, password: STRONG_PASSWORD, organisationName: 'Other' },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.fieldErrors.email).toBeDefined();
    const { rows } = await ctx.owner.query('SELECT count(*)::int AS n FROM organisations');
    expect(rows[0].n).toBe(1); // the failed attempt rolled back completely
  });

  it('returns per-field validation errors', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { origin: ORIGIN },
      payload: { name: '', email: 'nope', password: 'short', organisationName: '' },
    });
    expect(res.statusCode).toBe(400);
    const { fieldErrors } = res.json().error;
    expect(Object.keys(fieldErrors).sort()).toEqual([
      'email',
      'name',
      'organisationName',
      'password',
    ]);
  });

  it('writes audit records for the new organisation', async () => {
    const { me } = await register(ctx.app);
    const { rows } = await ctx.owner.query(
      'SELECT action FROM audit_logs WHERE organisation_id = $1 ORDER BY id',
      [me.activeOrganisation?.id],
    );
    expect(rows.map((r) => r.action)).toEqual(['organisation.created', 'auth.registered']);
  });
});

describe('login and sessions', () => {
  it('signs in with correct credentials and selects the first organisation', async () => {
    const { email, me: registered } = await register(ctx.app);
    const res = await login(email, STRONG_PASSWORD);
    expect(res.statusCode).toBe(200);
    expect(res.json<MeResponse>().activeOrganisation?.id).toBe(registered.activeOrganisation?.id);
  });

  it('normalises the email at login', async () => {
    const { email } = await register(ctx.app);
    const res = await login(`  ${email.toUpperCase()} `, STRONG_PASSWORD);
    expect(res.statusCode).toBe(200);
  });

  it('gives the same answer for a wrong password and an unknown account', async () => {
    const { email } = await register(ctx.app);
    const wrong = await login(email, 'wrong-password-here');
    const unknown = await login(uniqueEmail('ghost'), 'wrong-password-here');
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.json()).toEqual(unknown.json());
    expect(wrong.cookies.find((c) => c.name === COOKIE)).toBeUndefined();
  });

  it('records failed logins for existing accounts', async () => {
    const { email } = await register(ctx.app);
    await login(email, 'wrong-password-here');
    const { rows } = await ctx.owner.query(
      "SELECT count(*)::int AS n FROM audit_logs WHERE action = 'auth.login_failed'",
    );
    expect(rows[0].n).toBe(1);
  });

  it('rotates the session on login so a pre-existing token stops working', async () => {
    const { email, cookie: before } = await register(ctx.app);
    const res = await login(email, STRONG_PASSWORD, before);
    const after = sessionCookie(res);
    expect(after).not.toBe(before);
    expect((await as(ctx.app, before)('GET', '/api/auth/me')).statusCode).toBe(401);
    expect((await as(ctx.app, after)('GET', '/api/auth/me')).statusCode).toBe(200);
  });

  it('rejects requests without a session', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/auth/me' });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('UNAUTHENTICATED');
  });

  it('rejects a forged session token', async () => {
    await register(ctx.app);
    const res = await as(ctx.app, 'forged-token-value')('GET', '/api/auth/me');
    expect(res.statusCode).toBe(401);
  });

  it('rejects an expired session', async () => {
    const { cookie } = await register(ctx.app);
    await ctx.owner.query("UPDATE sessions SET expires_at = now() - interval '1 second'");
    expect((await as(ctx.app, cookie)('GET', '/api/auth/me')).statusCode).toBe(401);
  });

  it('logs out by deleting the session server-side', async () => {
    const { cookie } = await register(ctx.app);
    const res = await as(ctx.app, cookie)('POST', '/api/auth/logout');
    expect(res.statusCode).toBe(204);
    expect((await as(ctx.app, cookie)('GET', '/api/auth/me')).statusCode).toBe(401);
    const { rows } = await ctx.owner.query('SELECT count(*)::int AS n FROM sessions');
    expect(rows[0].n).toBe(0);
  });
});

describe('CSRF origin check', () => {
  it('blocks state-changing requests without an Origin or Referer', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'a@b.co', password: 'x' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('ORIGIN_REJECTED');
  });

  it('blocks requests from another origin', async () => {
    const { cookie } = await register(ctx.app);
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { origin: 'https://evil.example' },
      cookies: { [COOKIE]: cookie },
    });
    expect(res.statusCode).toBe(403);
    expect((await as(ctx.app, cookie)('GET', '/api/auth/me')).statusCode).toBe(200);
  });

  it('accepts a same-origin Referer when Origin is absent', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { referer: `${ORIGIN}/login` },
      payload: { email: 'a@b.co', password: 'x' },
    });
    expect(res.statusCode).toBe(401);
  });
});

describe('rate limiting', () => {
  it('limits repeated login attempts', async () => {
    const limited = await createTestContext({ AUTH_RATE_LIMIT_PER_MINUTE: '3' });
    try {
      const attempt = () =>
        limited.app.inject({
          method: 'POST',
          url: '/api/auth/login',
          headers: { origin: ORIGIN },
          payload: { email: 'a@b.co', password: 'x' },
        });
      for (let i = 0; i < 3; i++) expect((await attempt()).statusCode).toBe(401);
      const blocked = await attempt();
      expect(blocked.statusCode).toBe(429);
      expect(blocked.json().error.code).toBe('RATE_LIMITED');
    } finally {
      await limited.close();
    }
  });
});
