import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type {
  MeResponse,
  MfaSetupResponse,
  MfaStatusResponse,
  RecoveryCodesResponse,
} from '@mailora/shared';
import { base32Decode, hotp, totpStep } from '../src/lib/totp.js';
import {
  COOKIE,
  MemoryMailer,
  ORIGIN,
  STRONG_PASSWORD,
  as,
  createTestContext,
  deliverQueuedEmails,
  register,
  resetDatabase,
  type TestContext,
} from './helpers.js';
import { memberWithRole } from './tenant-helpers.js';

/** Two-factor sign-in (slice 22b, ADR-0020). */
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

const MFA_COOKIE = 'mailora_mfa';

const codeFor = (secret: string, offset = 0) =>
  hotp(base32Decode(secret), totpStep(Date.now()) + offset);
/** A code for an explicit step, so tests do not depend on a 30-second boundary. */
const codeAt = (secret: string, step: number) => hotp(base32Decode(secret), step);

const post = (
  url: string,
  payload: Record<string, unknown>,
  cookies: Record<string, string> = {},
) => ctx.app.inject({ method: 'POST', url, headers: { origin: ORIGIN }, payload, cookies });

const login = (email: string, password = STRONG_PASSWORD) =>
  post('/api/auth/login', { email, password });

async function signedIn() {
  const account = await register(ctx.app);
  await deliverQueuedEmails(ctx, mailer);
  mailer.sent.length = 0;
  return { ...account, userId: account.me.user.id, api: as(ctx.app, account.cookie) };
}

/** Turn it on with the code of `step`; later codes use `step + 1` (still within the window). */
async function enabled() {
  const account = await signedIn();
  const setup = await account.api('POST', '/api/account/mfa/setup', {
    currentPassword: STRONG_PASSWORD,
  });
  expect(setup.statusCode, setup.body).toBe(200);
  const { secret } = setup.json<MfaSetupResponse>();
  const step = totpStep(Date.now());
  const on = await account.api('POST', '/api/account/mfa/enable', { code: codeAt(secret, step) });
  expect(on.statusCode, on.body).toBe(200);
  const { recoveryCodes } = on.json<RecoveryCodesResponse>();
  await deliverQueuedEmails(ctx, mailer);
  return { ...account, secret, step, recoveryCodes };
}

/** Password step: the challenge cookie, and no session. */
async function challenge(email: string, password = STRONG_PASSWORD) {
  const res = await login(email, password);
  expect(res.statusCode, res.body).toBe(200);
  expect(res.json()).toEqual({ status: 'mfa_required' });
  expect(res.cookies.find((c) => c.name === COOKIE)).toBeUndefined();
  const cookie = res.cookies.find((c) => c.name === MFA_COOKIE);
  expect(cookie?.httpOnly).toBe(true);
  expect(cookie?.sameSite).toBe('Strict');
  return cookie!.value;
}

const answer = (token: string, code: string) =>
  post('/api/auth/mfa', { code }, { [MFA_COOKIE]: token });

async function audit(action: string) {
  const { rows } = await ctx.owner.query<{ metadata: Record<string, unknown> }>(
    'select metadata from audit_logs where action = $1',
    [action],
  );
  return rows;
}

describe('turning it on', () => {
  it('needs the password, then a code from the app; ends other sessions; gives ten codes', async () => {
    const account = await signedIn();
    const other = await login(account.email);
    const otherCookie = other.cookies.find((c) => c.name === COOKIE)!.value;

    const wrong = await account.api('POST', '/api/account/mfa/setup', {
      currentPassword: 'not-the-password',
    });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error.fieldErrors.currentPassword).toBeDefined();

    const setup = await account.api('POST', '/api/account/mfa/setup', {
      currentPassword: STRONG_PASSWORD,
    });
    const { secret, uri } = setup.json<MfaSetupResponse>();
    expect(setup.headers['cache-control']).toBe('no-store');
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(uri).toContain(`secret=${secret}`);
    expect(uri).toContain('issuer=Mailora');

    const bad = await account.api('POST', '/api/account/mfa/enable', { code: '000000' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.fieldErrors.code).toEqual(['That code is not right.']);
    expect((await account.api('GET', '/api/auth/me')).json<MeResponse>().user.mfaEnabled).toBe(
      false,
    );

    const on = await account.api('POST', '/api/account/mfa/enable', { code: codeFor(secret) });
    expect(on.statusCode, on.body).toBe(200);
    const { recoveryCodes } = on.json<RecoveryCodesResponse>();
    expect(recoveryCodes).toHaveLength(10);
    expect(on.headers['cache-control']).toBe('no-store');
    expect(new Set(recoveryCodes).size).toBe(10);
    for (const c of recoveryCodes) expect(c).toMatch(/^[A-Z2-7]{5}-[A-Z2-7]{5}$/);

    expect((await account.api('GET', '/api/auth/me')).json<MeResponse>().user.mfaEnabled).toBe(
      true,
    );
    expect((await account.api('GET', '/api/account/mfa')).json<MfaStatusResponse>()).toEqual({
      enabled: true,
      recoveryCodesLeft: 10,
    });
    // The session that existed before is gone; this one stays.
    expect((await as(ctx.app, otherCookie)('GET', '/api/auth/me')).statusCode).toBe(401);
    expect(await audit('auth.mfa_enabled')).toHaveLength(1);
    await deliverQueuedEmails(ctx, mailer);
    expect(mailer.to(account.email).map((m) => m.subject)).toContain(
      'Two-factor sign-in is on for your Mailora account',
    );

    // Only hashes are kept: neither the secret nor a code appears in the database text.
    const stored = await ctx.owner.query<{ h: string }>(
      'select code_hash as h from user_recovery_codes where user_id = $1',
      [account.userId],
    );
    expect(stored.rows.map((r) => r.h)).not.toContain(recoveryCodes[0]);
    expect(stored.rows[0]!.h).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refuses a new setup while on, and a restarted setup forgets the old secret', async () => {
    const account = await signedIn();
    const first = (
      await account.api('POST', '/api/account/mfa/setup', { currentPassword: STRONG_PASSWORD })
    ).json<MfaSetupResponse>();
    const second = (
      await account.api('POST', '/api/account/mfa/setup', { currentPassword: STRONG_PASSWORD })
    ).json<MfaSetupResponse>();
    expect(second.secret).not.toBe(first.secret);
    const stale = await account.api('POST', '/api/account/mfa/enable', {
      code: codeFor(first.secret),
    });
    expect(stale.statusCode).toBe(400);
    const on = await account.api('POST', '/api/account/mfa/enable', {
      code: codeFor(second.secret),
    });
    expect(on.statusCode, on.body).toBe(200);
    const again = await account.api('POST', '/api/account/mfa/setup', {
      currentPassword: STRONG_PASSWORD,
    });
    expect(again.statusCode).toBe(409);
  });
});

describe('signing in', () => {
  it('asks for a code after the password, and opens a session only with a right one', async () => {
    const { email, secret, step } = await enabled();
    const token = await challenge(email);
    expect(await audit('auth.mfa_challenged')).toHaveLength(1);

    const wrong = await answer(token, '123456');
    expect(wrong.statusCode).toBe(400);
    expect(wrong.cookies.find((c) => c.name === COOKIE)).toBeUndefined();

    // The code from setup was the current step's: the same one is refused once used.
    const replay = await answer(token, codeAt(secret, step));
    expect(replay.statusCode).toBe(400);
    expect(replay.json().error.message).toMatch(/just used/);

    const ok = await answer(token, codeAt(secret, step + 1));
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json<MeResponse>().user.email).toBe(email);
    const session = ok.cookies.find((c) => c.name === COOKIE)!.value;
    expect((await as(ctx.app, session)('GET', '/api/auth/me')).statusCode).toBe(200);
    expect((await audit('auth.login')).at(-1)!.metadata).toEqual({ mfa: 'totp' });

    // The challenge works once.
    const twice = await answer(token, codeAt(secret, step + 1));
    expect(twice.statusCode).toBe(400);
    expect(twice.json().error.code).toBe('MFA_CHALLENGE_INVALID');
  });

  it('refuses without a challenge, after it expires, and for a locked account', async () => {
    const { email, secret, step, userId } = await enabled();
    const none = await post('/api/auth/mfa', { code: codeAt(secret, step + 1) });
    expect(none.json().error.code).toBe('MFA_CHALLENGE_INVALID');

    const token = await challenge(email);
    await ctx.owner.query(`update mfa_challenges set expires_at = now() - interval '1 second'`);
    const late = await answer(token, codeAt(secret, step + 1));
    expect(late.json().error.code).toBe('MFA_CHALLENGE_INVALID');

    const fresh = await challenge(email);
    await ctx.owner.query('update users set locked_at = now() where id = $1', [userId]);
    const locked = await answer(fresh, codeAt(secret, step + 1));
    expect(locked.statusCode).toBe(403);
    expect(locked.cookies.find((c) => c.name === COOKIE)).toBeUndefined();
  });

  it('pauses codes after five wrong ones, emails the owner, and still takes a recovery code', async () => {
    const { email, secret, step, recoveryCodes } = await enabled();
    mailer.sent.length = 0;
    const token = await challenge(email);
    for (let i = 0; i < 4; i += 1) {
      expect((await answer(token, '000000')).statusCode).toBe(400);
    }
    const fifth = await answer(token, '000000');
    expect(fifth.statusCode).toBe(429);
    expect(Number(fifth.headers['retry-after'])).toBeGreaterThan(800);
    expect(fifth.json().error.message).toMatch(/Try again in 15 minutes, or use a recovery code/);
    const right = await answer(token, codeAt(secret, step + 1));
    expect(right.statusCode).toBe(429);
    expect(await audit('auth.mfa_failed')).toHaveLength(5);
    expect((await audit('auth.mfa_throttled')).map((r) => r.metadata)).toEqual([{ lockouts: 1 }]);
    await deliverQueuedEmails(ctx, mailer);
    expect(mailer.to(email).map((m) => m.subject)).toContain(
      'Someone entered your Mailora password and several wrong codes',
    );
    // Someone holding the password cannot lock the owner out: a recovery code still works.
    expect((await answer(token, 'AAAAA-AAAAA')).statusCode).toBe(429);
    const recovered = await answer(token, recoveryCodes[0]!);
    expect(recovered.statusCode, recovered.body).toBe(200);
  });

  it('waits an hour from the third pause in a day, and a password reset clears it', async () => {
    const { email, userId, secret, step } = await enabled();
    await ctx.owner.query(
      `update user_mfa set code_failures = 5, code_failures_since = now() - interval '20 minutes',
              lockouts = 3, lockouts_since = now() - interval '2 hours' where user_id = $1`,
      [userId],
    );
    const token = await challenge(email);
    const paused = await answer(token, codeAt(secret, step + 1));
    expect(paused.statusCode).toBe(429);
    expect(Number(paused.headers['retry-after'])).toBeGreaterThan(30 * 60);

    // The owner resets the password: the limit and the sign-in in progress are gone.
    await post('/api/auth/password-reset/request', { email });
    await deliverQueuedEmails(ctx, mailer);
    const reset = await post('/api/auth/password-reset/confirm', {
      token: mailer.token(email, '/reset-password'),
      password: 'a-brand-new-passphrase',
    });
    expect(reset.statusCode, reset.body).toBe(200);
    const { rows } = await ctx.owner.query<{ f: number; l: number }>(
      'select code_failures as f, lockouts as l from user_mfa where user_id = $1',
      [userId],
    );
    expect(rows[0]).toEqual({ f: 0, l: 0 });
    expect((await answer(token, codeAt(secret, step + 1))).json().error.code).toBe(
      'MFA_CHALLENGE_INVALID',
    );
    // Still on: a password reset does not turn it off.
    expect((await login(email, 'a-brand-new-passphrase')).json()).toEqual({
      status: 'mfa_required',
    });
  });

  it('ends a sign-in in progress when the password is changed or it is turned off', async () => {
    const { email, api, recoveryCodes } = await enabled();
    const before = await challenge(email);
    const changed = await api('POST', '/api/account/password', {
      currentPassword: STRONG_PASSWORD,
      newPassword: 'another-long-passphrase',
    });
    expect(changed.statusCode, changed.body).toBe(200);
    expect((await answer(before, recoveryCodes[0]!)).json().error.code).toBe(
      'MFA_CHALLENGE_INVALID',
    );
    const pending = await challenge(email, 'another-long-passphrase');
    const off = await api('POST', '/api/account/mfa/disable', {
      currentPassword: 'another-long-passphrase',
      code: recoveryCodes[1],
    });
    expect(off.statusCode, off.body).toBe(204);
    expect((await answer(pending, recoveryCodes[2]!)).json().error.code).toBe(
      'MFA_CHALLENGE_INVALID',
    );
  });

  it('answers timed out when two-factor was removed behind a live challenge', async () => {
    const { email, userId, recoveryCodes } = await enabled();
    const token = await challenge(email);
    // As if removed by a path that left the challenge (the `none` outcome).
    await ctx.owner.query('delete from user_mfa where user_id = $1', [userId]);
    const res = await answer(token, recoveryCodes[0]!);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('MFA_CHALLENGE_INVALID');
  });

  it('takes each recovery code once, says so by email, and counts what is left', async () => {
    const { email, recoveryCodes, api } = await enabled();
    mailer.sent.length = 0;
    // Spaces, dashes and case do not matter.
    const typed = recoveryCodes[0]!.toLowerCase().replace('-', ' ');
    const ok = await answer(await challenge(email), typed);
    expect(ok.statusCode, ok.body).toBe(200);
    expect((await audit('auth.login')).at(-1)!.metadata).toEqual({ mfa: 'recovery_code' });
    expect(await audit('auth.mfa_recovery_used')).toHaveLength(1);
    const again = await answer(await challenge(email), recoveryCodes[0]!);
    expect(again.statusCode).toBe(400);
    expect((await api('GET', '/api/account/mfa')).json<MfaStatusResponse>().recoveryCodesLeft).toBe(
      9,
    );
    await deliverQueuedEmails(ctx, mailer);
    expect(mailer.to(email).map((m) => m.subject)).toContain(
      'A recovery code was used to sign in to Mailora',
    );
  });

  it('signs in with the password alone for an account without it', async () => {
    const account = await signedIn();
    const res = await login(account.email);
    expect(res.statusCode).toBe(200);
    expect(res.cookies.find((c) => c.name === COOKIE)).toBeDefined();
    expect(res.cookies.find((c) => c.name === MFA_COOKIE)).toBeUndefined();
  });
});

describe('managing it', () => {
  it('makes new recovery codes with a code, and the old ones stop working', async () => {
    const { email, secret, step, recoveryCodes, api } = await enabled();
    const bad = await api('POST', '/api/account/mfa/recovery-codes', { code: '000000' });
    expect(bad.statusCode).toBe(400);
    const res = await api('POST', '/api/account/mfa/recovery-codes', {
      code: codeAt(secret, step + 1),
    });
    expect(res.statusCode, res.body).toBe(200);
    const fresh = res.json<RecoveryCodesResponse>().recoveryCodes;
    expect(fresh).toHaveLength(10);
    expect((await answer(await challenge(email), recoveryCodes[1]!)).statusCode).toBe(400);
    expect((await answer(await challenge(email), fresh[0]!)).statusCode).toBe(200);
    expect(await audit('auth.mfa_recovery_regenerated')).toHaveLength(1);
  });

  it('turns off with the password and a code (or a recovery code), then signs in without one', async () => {
    const { email, recoveryCodes, api } = await enabled();
    mailer.sent.length = 0;
    const noPassword = await api('POST', '/api/account/mfa/disable', {
      currentPassword: 'wrong-password',
      code: recoveryCodes[0],
    });
    expect(noPassword.statusCode).toBe(400);
    expect(noPassword.json().error.fieldErrors.currentPassword).toBeDefined();
    const noCode = await api('POST', '/api/account/mfa/disable', {
      currentPassword: STRONG_PASSWORD,
      code: '000000',
    });
    expect(noCode.statusCode).toBe(400);
    const off = await api('POST', '/api/account/mfa/disable', {
      currentPassword: STRONG_PASSWORD,
      code: recoveryCodes[0],
    });
    expect(off.statusCode, off.body).toBe(204);
    expect((await api('GET', '/api/auth/me')).json<MeResponse>().user.mfaEnabled).toBe(false);
    const { rows } = await ctx.owner.query<{ n: number }>(
      `select (select count(*) from user_mfa)::int + (select count(*) from user_recovery_codes)::int as n`,
    );
    expect(rows[0]!.n).toBe(0);
    expect((await login(email)).cookies.find((c) => c.name === COOKIE)).toBeDefined();
    await deliverQueuedEmails(ctx, mailer);
    expect(mailer.to(email).map((m) => m.subject)).toContain('Two-factor sign-in was turned off');
  });
});

describe('database guards', () => {
  it('keeps the secret and the code checks inside the database', async () => {
    const { userId } = await enabled();
    // The app role cannot read the secret, nor call the internal checker.
    await expect(
      ctx.database.pool.query('select totp_secret from user_mfa where user_id = $1', [userId]),
    ).rejects.toThrow(/permission denied/);
    await expect(
      ctx.database.pool.query(`select mfa_code_check($1, '000000', true, null)`, [userId]),
    ).rejects.toThrow(/permission denied/);
    await expect(
      ctx.database.pool.query('update users set mfa_enabled_at = null where id = $1', [userId]),
    ).rejects.toThrow(/permission denied/);
    // A short secret is refused.
    await expect(
      ctx.database.pool.query(`select app_mfa_begin($1, '\\x0102'::bytea)`, [userId]),
    ).rejects.toThrow(/WEAK_SECRET/);
  });
});

describe('setup QR code (AUD-399)', () => {
  it('returns the otpauth address drawn as an SVG', async () => {
    const account = await signedIn();
    const setup = await account.api('POST', '/api/account/mfa/setup', {
      currentPassword: STRONG_PASSWORD,
    });
    const body = setup.json<MfaSetupResponse>();
    expect(body.qrSvg).toMatch(/^<svg[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    expect(body.qrSvg).toContain('<path');
    // Only the QR drawing: no script or links an image could carry.
    expect(body.qrSvg).not.toMatch(/<script|href=|on[a-z]+=/i);
  });
});

describe('an organisation that requires it (AUD-400)', () => {
  it('only someone using it can require it; members without it are refused until they turn it on', async () => {
    const { owner, api: member, cookie } = await memberWithRole(ctx, 'analyst');
    const require = (on: boolean) =>
      owner.api('PUT', '/api/organisation/security', {
        organisationId: owner.orgId,
        requireMfa: on,
      });
    const first = await require(true);
    expect(first.statusCode).toBe(409);
    expect(first.json<{ error: { code: string } }>().error.code).toBe('MFA_SETUP_FIRST');

    await ctx.owner.query('update users set mfa_enabled_at = now() where id = $1', [owner.userId]);
    const on = await require(true);
    expect(on.statusCode, on.body).toBe(200);
    expect(on.json<MeResponse>().activeOrganisation!.requireMfa).toBe(true);
    expect(await audit('organisation.mfa_required')).toHaveLength(1);
    // Saying it again changes and audits nothing.
    expect((await require(true)).statusCode).toBe(200);
    expect(await audit('organisation.mfa_required')).toHaveLength(1);

    // The member: refused the organisation's data, but can still reach their account.
    const contacts = await member('GET', '/api/contacts');
    expect(contacts.statusCode).toBe(403);
    expect(contacts.json<{ error: { code: string } }>().error.code).toBe('MFA_REQUIRED');
    const me = await member('GET', '/api/auth/me');
    expect(me.statusCode).toBe(200);
    expect(me.json<MeResponse>().activeOrganisation!.requireMfa).toBe(true);
    expect((await member('GET', '/api/account/mfa')).statusCode).toBe(200);
    // The owner, who uses it, is let in; the member list shows who does.
    const members = await owner.api('GET', '/api/organisation/members');
    expect(members.statusCode).toBe(200);
    const list = members.json<{ members: Array<{ userId: string; mfaEnabled: boolean }> }>()
      .members;
    expect(list.find((m) => m.userId === owner.userId)?.mfaEnabled).toBe(true);
    expect(list.filter((m) => !m.mfaEnabled)).toHaveLength(1);

    // Once the member turns it on, they are let in.
    const memberId = (await member('GET', '/api/auth/me')).json<MeResponse>().user.id;
    await ctx.owner.query('update users set mfa_enabled_at = now() where id = $1', [memberId]);
    expect((await member('GET', '/api/contacts')).statusCode).toBe(200);
    // While it is required, even an owner without it is refused, this setting included.
    await ctx.owner.query('update users set mfa_enabled_at = null where id = $1', [owner.userId]);
    const without = await require(false);
    expect(without.statusCode).toBe(403);
    expect(without.json<{ error: { code: string } }>().error.code).toBe('MFA_REQUIRED');
    await ctx.owner.query('update users set mfa_enabled_at = now() where id = $1', [owner.userId]);
    expect((await require(false)).json<MeResponse>().activeOrganisation!.requireMfa).toBe(false);
    expect(await audit('organisation.mfa_not_required')).toHaveLength(1);
    void cookie;
  });

  it('is changed only by those who may update the organisation, in their own organisation', async () => {
    const { owner, api: member } = await memberWithRole(ctx, 'admin');
    const analyst = await memberWithRole(ctx, 'analyst');
    const refused = await analyst.api('PUT', '/api/organisation/security', {
      organisationId: analyst.owner.orgId,
      requireMfa: false,
    });
    expect(refused.statusCode).toBe(403);
    const wrongOrg = await owner.api('PUT', '/api/organisation/security', {
      organisationId: analyst.owner.orgId,
      requireMfa: false,
    });
    expect(wrongOrg.statusCode).toBe(409);
    // Who uses it is shown only to those who manage the organisation.
    const seen = await analyst.api('GET', '/api/organisation/members');
    expect(seen.statusCode).toBe(200);
    const rows = seen.json<{ members: Array<{ mfaEnabled: boolean | null }> }>().members;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((m) => m.mfaEnabled === null)).toBe(true);
    const managed = await owner.api('GET', '/api/organisation/members');
    expect(
      managed
        .json<{ members: Array<{ mfaEnabled: boolean | null }> }>()
        .members.every((m) => typeof m.mfaEnabled === 'boolean'),
    ).toBe(true);
    expect((await member('GET', '/api/auth/me')).statusCode).toBe(200);
  });
});
