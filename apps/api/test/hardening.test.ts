import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { MeResponse } from '@mailora/shared';
import { requestPath } from '../src/lib/csrf.js';
import { requireAuth } from '../src/lib/http.js';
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

// Regression tests for the independent security review of 2026-12-17
// (docs/audits/CODEBASE_AUDIT.md, AUD-013 … AUD-021).

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx.close());
beforeEach(async () => resetDatabase(ctx.owner));

function login(c: TestContext, email: string, password: string, forwardedFor?: string) {
  return c.app.inject({
    method: 'POST',
    url: '/api/auth/login',
    headers: {
      origin: ORIGIN,
      ...(forwardedFor ? { 'x-forwarded-for': forwardedFor } : {}),
    },
    payload: { email, password },
  });
}

describe('AUD-013: client IP cannot be forged behind a trusted proxy', () => {
  let proxied: TestContext;
  beforeEach(async () => {
    proxied = await createTestContext({ TRUST_PROXY: '1', AUTH_RATE_LIMIT_PER_MINUTE: '3' });
  });
  afterEach(async () => proxied.close());

  it('rate-limits on the proxy-appended address, ignoring client-supplied entries', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      // The client sends a fresh fake address each time; Nginx appends the real one.
      const res = await login(proxied, 'a@b.co', 'x', `198.51.100.${i}, 203.0.113.7`);
      statuses.push(res.statusCode);
    }
    expect(statuses).toEqual([401, 401, 401, 429]);
  });
});

describe('AUD-014: per-account login throttle', () => {
  let throttled: TestContext;
  beforeEach(async () => {
    throttled = await createTestContext({ TRUST_PROXY: '1', LOGIN_FAILURES_PER_ACCOUNT: '3' });
  });
  afterEach(async () => throttled.close());

  it('throttles one account across rotating IPs without affecting others', async () => {
    const { email: victim } = await register(throttled.app);
    const { email: other } = await register(throttled.app);
    for (let i = 0; i < 3; i++) {
      expect((await login(throttled, victim, 'wrong-guess', `203.0.113.${i}`)).statusCode).toBe(
        401,
      );
    }
    const blocked = await login(throttled, victim, STRONG_PASSWORD, '203.0.113.99');
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect((await login(throttled, other, STRONG_PASSWORD, '203.0.113.98')).statusCode).toBe(200);
  });

  it('answers the same for throttled unknown and known accounts', async () => {
    const { email } = await register(throttled.app);
    const ghost = uniqueEmail('ghost');
    for (let i = 0; i < 3; i++) {
      await login(throttled, email, 'wrong-guess');
      await login(throttled, ghost, 'wrong-guess');
    }
    const known = await login(throttled, email, 'wrong-guess');
    const unknown = await login(throttled, ghost, 'wrong-guess');
    expect(known.statusCode).toBe(429);
    expect(known.json()).toEqual(unknown.json());
  });
});

describe('AUD-016: origin check uses the parsed path', () => {
  it('extracts the pathname from absolute-form targets', () => {
    expect(requestPath('http://localhost/api/auth/login')).toBe('/api/auth/login');
    expect(requestPath('/api/auth/login?x=1')).toBe('/api/auth/login');
  });

  it('blocks an absolute-form request line without an Origin header', async () => {
    // inject() normalises URLs, so use a real socket and a raw request line.
    const server = await createTestContext();
    try {
      await server.app.listen({ host: '127.0.0.1', port: 0 });
      const { port } = server.app.server.address() as AddressInfo;
      const body = JSON.stringify({ email: 'a@b.co', password: 'x' });
      const raw = await new Promise<string>((resolve, reject) => {
        const socket = net.connect(port, '127.0.0.1', () => {
          socket.end(
            `POST http://127.0.0.1:${port}/api/auth/login HTTP/1.1\r\n` +
              `Host: 127.0.0.1:${port}\r\nContent-Type: application/json\r\n` +
              `Content-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
          );
        });
        let data = '';
        socket.on('data', (chunk) => (data += chunk.toString()));
        socket.on('end', () => resolve(data));
        socket.on('error', reject);
      });
      expect(raw.split('\r\n')[0]).toBe('HTTP/1.1 403 Forbidden');
      expect(raw).toContain('ORIGIN_REJECTED');
    } finally {
      await server.close();
    }
  });
});

describe('AUD-017: the public API never accepts cookie sessions', () => {
  let withV1: TestContext;
  beforeEach(async () => {
    withV1 = await createTestContext();
    withV1.app.get('/api/v1/probe', async (request) => {
      await requireAuth(request);
      return { ok: true };
    });
  });
  afterEach(async () => withV1.close());

  it('treats a session cookie as unauthenticated under /api/v1', async () => {
    const { cookie } = await register(withV1.app);
    const res = await as(withV1.app, cookie)('GET', '/api/v1/probe');
    expect(res.statusCode).toBe(401);
  });
});

describe('AUD-019: sessions have an absolute lifetime', () => {
  it('rejects an active session past its absolute expiry', async () => {
    const { cookie } = await register(ctx.app);
    await ctx.owner.query(
      "UPDATE sessions SET absolute_expires_at = now() - interval '1 second', expires_at = now() + interval '1 day'",
    );
    expect((await as(ctx.app, cookie)('GET', '/api/auth/me')).statusCode).toBe(401);
  });

  it('never slides idle expiry past the absolute limit', async () => {
    const { cookie } = await register(ctx.app);
    await ctx.owner.query(
      "UPDATE sessions SET last_seen_at = now() - interval '2 hours', absolute_expires_at = now() + interval '1 hour'",
    );
    expect((await as(ctx.app, cookie)('GET', '/api/auth/me')).statusCode).toBe(200);
    const { rows } = await ctx.owner.query(
      'SELECT expires_at <= absolute_expires_at AS ok FROM sessions',
    );
    expect(rows[0].ok).toBe(true);
  });

  it('sets the cookie to expire at the absolute limit', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { origin: ORIGIN },
      payload: {
        name: 'N',
        email: uniqueEmail(),
        password: STRONG_PASSWORD,
        organisationName: 'Org',
      },
    });
    const cookie = res.cookies.find((c) => c.name === COOKIE)!;
    const { rows } = await ctx.owner.query('SELECT absolute_expires_at FROM sessions');
    expect(
      Math.abs(cookie.expires!.getTime() - rows[0].absolute_expires_at.getTime()),
    ).toBeLessThan(1000);
  });
});

describe('AUD-020: registering while signed in revokes the previous session', () => {
  it('deletes the old session row', async () => {
    const { cookie: first } = await register(ctx.app);
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { origin: ORIGIN },
      cookies: { [COOKIE]: first },
      payload: {
        name: 'Second',
        email: uniqueEmail(),
        password: STRONG_PASSWORD,
        organisationName: 'Second Org',
      },
    });
    expect(res.statusCode).toBe(201);
    expect(sessionCookie(res)).not.toBe(first);
    expect((await as(ctx.app, first)('GET', '/api/auth/me')).statusCode).toBe(401);
  });
});

describe('AUD-018: stale active organisation does not widen visibility', () => {
  it('reports no active organisation once the membership is gone', async () => {
    const { cookie, me } = await register(ctx.app);
    await ctx.owner.query('DELETE FROM memberships WHERE user_id = $1', [me.user.id]);
    const res = await as(ctx.app, cookie)('GET', '/api/auth/me');
    const body = res.json<MeResponse>();
    expect(body.activeOrganisation).toBeNull();
    expect(body.organisations).toEqual([]);
  });
});

describe('AUD-021: organisation creation is rate limited', () => {
  it('stops after 10 creations per hour', async () => {
    const { cookie } = await register(ctx.app);
    const call = as(ctx.app, cookie);
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      statuses.push((await call('POST', '/api/organisations', { name: `Org ${i}` })).statusCode);
    }
    expect(statuses.slice(0, 10).every((s) => s === 201)).toBe(true);
    expect(statuses[10]).toBe(429);
  });
});

describe('error handler', () => {
  it('does not pass through messages of non-framework client errors', async () => {
    const c = await createTestContext();
    try {
      c.app.get('/api/probe-error', async () => {
        throw Object.assign(new Error('internal detail: table users'), { statusCode: 400 });
      });
      const res = await c.app.inject({ method: 'GET', url: '/api/probe-error' });
      expect(res.statusCode).toBe(400);
      expect(res.body).not.toContain('internal detail');
    } finally {
      await c.close();
    }
  });

  it('keeps useful framework messages such as invalid JSON', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      payload: '{not json',
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toMatch(/^FST_/);
  });
});
