/**
 * Real email from a staging server (ADR-0038): who may turn it on, with what,
 * for how long, and that each message is copied only while it is on.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AdminSessionState, ApiErrorBody, LiveEmailStatus } from '@mailora/shared';
import { withLiveCopies } from '../src/delivery/live-email.js';
import {
  createMemoryProvider,
  type DeliveryMessage,
  type SendOutcome,
} from '../src/delivery/providers.js';
import { base32Decode, hotp, newTotpSecret, totpStep } from '../src/lib/totp.js';
import {
  COOKIE,
  MemoryMailer,
  ORIGIN,
  createTestContext,
  resetDatabase,
  type TestContext,
} from './helpers.js';
import { tenant, type Tenant } from './tenant-helpers.js';

const STAGING = {
  STAGING_LIVE_EMAIL: 'true',
  STAGING_LIVE_SMTP_HOST: 'smtp.relay.example',
  STAGING_LIVE_MAIL_FROM: 'Mailora <no-reply@staging.example.com>',
};
const URL_ = '/api/admin/live-email';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext(STAGING);
});
afterAll(async () => ctx.close());
beforeEach(async () => resetDatabase(ctx.owner));

const errorOf = (res: { json: <T>() => T }) => res.json<ApiErrorBody>().error;
const codeFor = (secret: string, offset = 0) =>
  hotp(base32Decode(secret), totpStep(Date.now()) + offset);

/** An administrator in the portal, entered with the previous step's code. */
async function anAdmin(c: TestContext = ctx) {
  const t: Tenant = await tenant(c, 'Root');
  const secret = newTotpSecret();
  await c.owner.query('update users set email_verified_at = now() where id = $1', [t.userId]);
  await c.owner.query('insert into platform_admins (user_id, totp_secret) values ($1, $2)', [
    t.userId,
    base32Decode(secret),
  ]);
  const entered = await c.app.inject({
    method: 'POST',
    url: '/api/admin/session',
    headers: { origin: ORIGIN },
    cookies: { [COOKIE]: t.cookie },
    payload: { code: codeFor(secret, -1) },
  });
  expect(entered.json<AdminSessionState>().active, entered.body).toBe(true);
  const admin = entered.cookies.find((x) => x.name === 'mailora_admin')!.value;
  const api = (method: 'GET' | 'POST' | 'DELETE', payload?: object) =>
    c.app.inject({
      method,
      url: URL_,
      headers: { origin: ORIGIN },
      cookies: { [COOKIE]: t.cookie, mailora_admin: admin },
      ...(payload ? { payload } : {}),
    });
  const on = (over: object = {}) =>
    api('POST', {
      minutes: 60,
      reason: 'Checking Gmail',
      confirm: 'SEND REAL EMAIL',
      code: codeFor(secret),
      ...over,
    });
  return { t, secret, api, on };
}
const windows = async () =>
  (await ctx.owner.query('select * from live_email_windows order by opened_at')).rows;

const message: DeliveryMessage = {
  from: { name: 'Shop', address: 'news@shop.example' },
  to: 'person@example.test',
  subject: 'Hello',
  html: '<p>Hello</p>',
  text: 'Hello',
  headers: {},
};
const platformEmail = { to: 'person@example.test', subject: 'S', text: 't', html: 'h' };

function sending(
  options: {
    usual?: () => SendOutcome;
    live?: () => SendOutcome | Promise<SendOutcome>;
    timeoutMs?: number;
  } = {},
) {
  const usual = { provider: createMemoryProvider(options.usual), mailer: new MemoryMailer() };
  const live = { provider: createMemoryProvider(options.live), mailer: new MemoryMailer() };
  const warnings: object[] = [];
  const wrapped = withLiveCopies(ctx.database.db, usual, {
    ...live,
    timeoutMs: options.timeoutMs,
    log: { warn: (o) => warnings.push(o) },
  });
  return { usual, live, wrapped, warnings };
}

describe('turning real email on', () => {
  it('is off to begin with', async () => {
    const { api } = await anAdmin();
    expect((await api('GET')).json<LiveEmailStatus>()).toEqual({
      available: true,
      relay: 'smtp.relay.example',
      active: false,
      window: null,
    });
  });

  it('needs an administrator, and is audited with its reason and end', async () => {
    const other = await tenant(ctx, 'Someone');
    expect((await other.api('POST', URL_, {})).statusCode).toBe(401);
    const { t, on } = await anAdmin();
    const res = await on();
    expect(res.statusCode, res.body).toBe(200);
    const status = res.json<LiveEmailStatus>();
    expect(status.active).toBe(true);
    expect(status.window).toMatchObject({ reason: 'Checking Gmail', sent: 0, failed: 0 });
    const length = Date.parse(status.window!.expiresAt) - Date.parse(status.window!.openedAt);
    expect(length).toBe(60 * 60_000);
    const { rows } = await ctx.owner.query(
      `select actor_user_id, metadata, is_platform_action from audit_logs where action = 'admin.live_email_on'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor_user_id: t.userId, is_platform_action: true });
    expect(rows[0].metadata).toMatchObject({ minutes: 60, reason: 'Checking Gmail' });
  });

  it.each([
    ['no duration', { minutes: undefined }],
    ['a duration not offered', { minutes: 61 }],
    ['more than a day', { minutes: 1441 }],
    ['no reason', { reason: ' ' }],
    ['no phrase', { confirm: undefined }],
    ['the phrase in small letters', { confirm: 'send real email' }],
    ['no code', { code: undefined }],
  ])('refuses %s', async (_name, over) => {
    const { on } = await anAdmin();
    expect((await on(over)).statusCode).toBe(400);
    expect(await windows()).toEqual([]);
  });

  it('refuses a wrong code and the code the portal was opened with, and counts them', async () => {
    const { on, secret } = await anAdmin();
    const used = await on({ code: codeFor(secret, -1) });
    expect(used.statusCode).toBe(401);
    for (let i = 0; i < 4; i++) {
      expect(errorOf(await on({ code: '000000' })).code).toBe('INVALID_CODE');
    }
    // Five wrong: even the right one waits.
    expect((await on()).statusCode).toBe(429);
    expect(await windows()).toEqual([]);
    const { rows } = await ctx.owner.query(
      `select count(*)::int as n from audit_logs where action = 'admin.code_failed'`,
    );
    expect(rows[0].n).toBe(5);
  });

  it('cannot be extended while on, and keeps the first end', async () => {
    const { on, secret } = await anAdmin();
    await on({ minutes: 15 });
    const again = await on({ minutes: 1440, code: codeFor(secret, 1) });
    expect(errorOf(again).code).toBe('LIVE_EMAIL_ON');
    expect(await windows()).toHaveLength(1);
  });

  it('is limited to 24 hours by the database itself', async () => {
    await expect(
      ctx.owner.query(
        `insert into live_email_windows (reason, expires_at) values ('x', now() + interval '25 hours')`,
      ),
    ).rejects.toThrow(/live_email_windows_length/);
    const app = ctx.database.pool;
    await expect(app.query('select * from live_email_windows')).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      app.query(`insert into live_email_windows (reason, expires_at) values ('x', now())`),
    ).rejects.toThrow(/permission denied/);
    await expect(
      app.query(`select app_admin_live_email_open('not-a-token', '000000', 15, 'x')`),
    ).rejects.toThrow(/admin:SESSION_INVALID/);
    await expect(
      app.query(`select admin_code_check(null::admin_sessions, '000000')`),
    ).rejects.toThrow(/permission denied/);
  });

  it('turns off with one request, audited once', async () => {
    const { api, on } = await anAdmin();
    await on();
    const off = (await api('DELETE')).json<LiveEmailStatus>();
    expect(off.active).toBe(false);
    expect(off.window!.closedAt).not.toBeNull();
    expect((await api('DELETE')).statusCode).toBe(200);
    const { rows } = await ctx.owner.query(
      `select count(*)::int as n from audit_logs where action = 'admin.live_email_off'`,
    );
    expect(rows[0].n).toBe(1);
  });

  it('is refused by a server that is not staging, or has no relay', async () => {
    const production = await createTestContext();
    const noRelay = await createTestContext({ STAGING_LIVE_EMAIL: 'true' });
    try {
      const a = await anAdmin(production);
      expect((await a.api('GET')).json<LiveEmailStatus>().available).toBe(false);
      expect((await a.on()).statusCode).toBe(404);
      const b = await anAdmin(noRelay);
      expect((await b.api('GET')).json<LiveEmailStatus>().relay).toBeNull();
      expect(errorOf(await b.on()).code).toBe('LIVE_EMAIL_NOT_SET_UP');
      expect(await windows()).toEqual([]);
    } finally {
      await production.close();
      await noRelay.close();
    }
  });
});

describe('real copies', () => {
  it('go out only while it is on: before, during, after it is turned off', async () => {
    const { api, on } = await anAdmin();
    const { usual, live, wrapped } = sending();
    const both = async () => {
      expect(await wrapped.provider.send(message)).toMatchObject({ ok: true });
      await wrapped.mailer.send(platformEmail);
    };
    await both();
    expect([live.provider.sent.length, live.mailer.sent.length]).toEqual([0, 0]);
    await on();
    await both();
    expect(live.provider.sent).toEqual([message]);
    expect(live.mailer.sent).toEqual([platformEmail]);
    expect((await api('GET')).json<LiveEmailStatus>().window).toMatchObject({ sent: 2, failed: 0 });
    await api('DELETE');
    await both();
    expect([live.provider.sent.length, live.mailer.sent.length]).toEqual([1, 1]);
    // The catcher got everything.
    expect([usual.provider.sent.length, usual.mailer.sent.length]).toEqual([3, 3]);
  });

  it('stop by themselves when the time is up', async () => {
    const { api, on } = await anAdmin();
    await on({ minutes: 15 });
    await ctx.owner.query(
      `update live_email_windows set opened_at = opened_at - interval '15 minutes',
                                     expires_at = expires_at - interval '15 minutes'`,
    );
    const { live, wrapped } = sending();
    await wrapped.provider.send(message);
    await wrapped.mailer.send(platformEmail);
    expect([live.provider.attempts.length, live.mailer.sent.length]).toEqual([0, 0]);
    const status = (await api('GET')).json<LiveEmailStatus>();
    expect(status).toMatchObject({ active: false, window: { closedAt: null } });
  });

  it('are not sent for a message the catcher refused', async () => {
    const { on } = await anAdmin();
    await on();
    const refused: SendOutcome = { ok: false, kind: 'temporary', code: 'smtp_451' };
    const { live, wrapped } = sending({ usual: () => refused });
    expect(await wrapped.provider.send(message)).toEqual(refused);
    expect(live.provider.attempts).toEqual([]);
  });

  it('that fail or hang are counted, and change nothing for the campaign', async () => {
    const { api, on } = await anAdmin();
    await on();
    const fails = sending({ live: () => ({ ok: false, kind: 'refused', code: 'smtp_550' }) });
    expect(await fails.wrapped.provider.send(message)).toMatchObject({ ok: true });
    expect(fails.warnings).toEqual([{ code: 'smtp_550' }]);
    fails.live.mailer.send = async () => {
      throw Object.assign(new Error('550 person@example.test unknown'), { code: 'EENVELOPE' });
    };
    await fails.wrapped.mailer.send(platformEmail);
    expect(fails.warnings[1]).toEqual({ code: 'EENVELOPE' });
    const hangs = sending({ live: () => new Promise(() => {}), timeoutMs: 20 });
    expect(await hangs.wrapped.provider.send(message)).toMatchObject({ ok: true });
    expect((await api('GET')).json<LiveEmailStatus>().window).toMatchObject({
      sent: 0,
      failed: 3,
      lastFailure: 'timeout',
    });
  });

  it('do not pile up behind a relay that hangs', async () => {
    const { api, on } = await anAdmin();
    await on();
    let answer!: (outcome: SendOutcome) => void;
    const { live, wrapped } = sending({
      live: () => new Promise<SendOutcome>((resolve) => (answer = resolve)),
      timeoutMs: 20,
    });
    await wrapped.provider.send(message);
    await wrapped.provider.send(message);
    await wrapped.mailer.send(platformEmail);
    // Only the first was handed over; the rest are in the catcher alone.
    expect([live.provider.attempts.length, live.mailer.sent.length]).toEqual([1, 0]);
    expect((await api('GET')).json<LiveEmailStatus>().window).toMatchObject({
      sent: 0,
      failed: 3,
      lastFailure: 'relay_busy',
    });
    // Once the relay answers, copies go out again.
    answer({ ok: true, messageId: null });
    await new Promise((resolve) => setImmediate(resolve));
    await wrapped.mailer.send(platformEmail);
    expect(live.mailer.sent).toEqual([platformEmail]);
  });

  it('are not sent when the database cannot say it is on', async () => {
    const { on } = await anAdmin();
    await on();
    const usual = { provider: createMemoryProvider(), mailer: new MemoryMailer() };
    const live = { provider: createMemoryProvider(), mailer: new MemoryMailer() };
    const broken = {
      execute: async () => {
        throw new Error('down');
      },
    } as unknown as TestContext['database']['db'];
    const wrapped = withLiveCopies(broken, usual, { ...live, log: { warn: () => {} } });
    expect(await wrapped.provider.send(message)).toMatchObject({ ok: true });
    expect(live.provider.attempts).toEqual([]);
  });
});
