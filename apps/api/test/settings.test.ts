import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { MeResponse } from '@mailora/shared';
import {
  MemoryMailer,
  ORIGIN,
  STRONG_PASSWORD,
  as,
  createTestContext,
  deliverQueuedEmails,
  register,
  resetDatabase,
  sessionCookie,
  uniqueEmail,
  type TestContext,
} from './helpers.js';
import { memberWithRole } from './tenant-helpers.js';

/** Account settings and organisation rename (slice 22a, AUD-362). */
let ctx: TestContext;
let mailer: MemoryMailer;
beforeAll(async () => {
  // Below the password route's own limit (10 an hour), so a 429 here can only
  // come from the per-account sign-in throttle.
  ctx = await createTestContext({ LOGIN_FAILURES_PER_ACCOUNT: '3' });
});
afterAll(async () => ctx.close());
beforeEach(async () => {
  await resetDatabase(ctx.owner);
  mailer = new MemoryMailer();
});

const NEW_PASSWORD = 'another-long-passphrase';

const post = (url: string, payload: Record<string, unknown>) =>
  ctx.app.inject({ method: 'POST', url, headers: { origin: ORIGIN }, payload });
const login = (email: string, password: string) => post('/api/auth/login', { email, password });

async function signedIn() {
  const account = await register(ctx.app);
  await deliverQueuedEmails(ctx, mailer); // the verification email
  mailer.sent.length = 0;
  return { ...account, api: as(ctx.app, account.cookie) };
}

async function audit(action: string) {
  const { rows } = await ctx.owner.query<{ metadata: Record<string, unknown> }>(
    'select metadata from audit_logs where action = $1',
    [action],
  );
  return rows;
}

describe('profile', () => {
  it('changes the name, refuses control characters, and records it', async () => {
    const { api } = await signedIn();
    const res = await api('PATCH', '/api/account/profile', { name: '  Ada King ' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<MeResponse>().user.name).toBe('Ada King');
    expect((await api('GET', '/api/auth/me')).json<MeResponse>().user.name).toBe('Ada King');
    const bad = await api('PATCH', '/api/account/profile', { name: 'Ada\r\nBcc: x@y.z' });
    expect(bad.statusCode).toBe(400);
    expect(await audit('account.profile_updated')).toHaveLength(1);
  });
});

describe('password change', () => {
  it('needs the current password, keeps this session and ends the others', async () => {
    const { api, email, cookie } = await signedIn();
    const other = sessionCookie(await login(email, STRONG_PASSWORD));

    const wrong = await api('POST', '/api/account/password', {
      currentPassword: 'not-the-password',
      newPassword: NEW_PASSWORD,
    });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error.fieldErrors.currentPassword).toBeDefined();
    const same = await api('POST', '/api/account/password', {
      currentPassword: STRONG_PASSWORD,
      newPassword: STRONG_PASSWORD,
    });
    expect(same.statusCode).toBe(400);

    const res = await api('POST', '/api/account/password', {
      currentPassword: STRONG_PASSWORD,
      newPassword: NEW_PASSWORD,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect((await as(ctx.app, cookie)('GET', '/api/auth/me')).statusCode).toBe(200);
    expect((await as(ctx.app, other)('GET', '/api/auth/me')).statusCode).toBe(401);
    expect((await login(email, STRONG_PASSWORD)).statusCode).toBe(401);
    expect((await login(email, NEW_PASSWORD)).statusCode).toBe(200);

    await deliverQueuedEmails(ctx, mailer);
    const notice = mailer.last(email);
    expect(notice.subject).toBe('Your Mailora password was changed');
    expect(notice.text).toContain('your other sessions were signed out');
    expect(await audit('auth.password_changed')).toHaveLength(1);
    expect(await audit('auth.password_confirm_failed')).toHaveLength(1);
  });

  it('voids a reset link sent before the change', async () => {
    const { api, email } = await signedIn();
    await post('/api/auth/password-reset/request', { email });
    await deliverQueuedEmails(ctx, mailer);
    const token = mailer.token(email, '/reset-password');
    await api('POST', '/api/account/password', {
      currentPassword: STRONG_PASSWORD,
      newPassword: NEW_PASSWORD,
    });
    const reset = await post('/api/auth/password-reset/confirm', {
      token,
      password: 'a-third-long-passphrase',
    });
    expect(reset.statusCode).toBe(400);
    expect((await login(email, NEW_PASSWORD)).statusCode).toBe(200);
  });

  it('counts wrong current passwords towards the sign-in limit', async () => {
    const { api, email } = await signedIn();
    for (let i = 0; i < 3; i++) {
      const res = await api('POST', '/api/account/password', {
        currentPassword: `wrong-${i}`,
        newPassword: NEW_PASSWORD,
      });
      expect(res.statusCode).toBe(400);
    }
    // The right password is refused too while the limit lasts, and so is sign-in.
    const right = await api('POST', '/api/account/password', {
      currentPassword: STRONG_PASSWORD,
      newPassword: NEW_PASSWORD,
    });
    expect(right.statusCode).toBe(429);
    expect(right.json().error.message).toMatch(/Too many wrong passwords/);
    expect((await login(email, STRONG_PASSWORD)).statusCode).toBe(429);
    ctx.app.loginThrottle.reset(email);
  });
});

describe('email change', () => {
  it('changes the address only once the link to the new inbox is opened', async () => {
    const { api, email, cookie } = await signedIn();
    const next = uniqueEmail('moved');

    const wrong = await api('POST', '/api/account/email', {
      email: next,
      currentPassword: 'nope-nope-nope',
    });
    expect(wrong.statusCode).toBe(400);
    const same = await api('POST', '/api/account/email', {
      email: email.toUpperCase(),
      currentPassword: STRONG_PASSWORD,
    });
    expect(same.statusCode).toBe(400);

    const res = await api('POST', '/api/account/email', {
      email: next,
      currentPassword: STRONG_PASSWORD,
    });
    expect(res.statusCode, res.body).toBe(202);
    const me = (await api('GET', '/api/auth/me')).json<MeResponse>();
    expect(me.user).toMatchObject({ email, pendingEmail: next });
    // Nothing changes before the link is opened.
    expect((await login(email, STRONG_PASSWORD)).statusCode).toBe(200);

    await deliverQueuedEmails(ctx, mailer);
    // The current address hears of it at once, with the way to stop it.
    const warning = mailer.last(email);
    expect(warning.subject).toBe('Someone asked to change your Mailora email address');
    expect(warning.text).toContain(next);
    expect(warning.text).toContain('/forgot-password');
    const token = mailer.token(next, '/confirm-email');
    const confirm = await post('/api/auth/email-change/confirm', { token });
    expect(confirm.statusCode, confirm.body).toBe(200);
    expect(confirm.json()).toEqual({ status: 'email_changed', email: next });

    const after = (await as(ctx.app, cookie)('GET', '/api/auth/me')).json<MeResponse>();
    expect(after.user).toMatchObject({ email: next, pendingEmail: null, emailVerified: true });
    expect((await login(email, STRONG_PASSWORD)).statusCode).toBe(401);
    expect((await login(next, STRONG_PASSWORD)).statusCode).toBe(200);

    // The previous address is told where the account went.
    await deliverQueuedEmails(ctx, mailer);
    const notice = mailer.last(email);
    expect(notice.subject).toBe('Your Mailora email address was changed');
    expect(notice.text).toContain(next);

    const again = await post('/api/auth/email-change/confirm', { token });
    expect(again.json().error.code).toBe('TOKEN_INVALID');
    expect((await audit('auth.email_change_requested'))[0]!.metadata).toEqual({
      from: email,
      to: next,
    });
    expect((await audit('auth.email_changed'))[0]!.metadata).toEqual({ from: email, to: next });
  });

  it('lets the previous address undo the change, signing everyone out (AUD-387)', async () => {
    const { api, email, cookie } = await signedIn();
    const next = uniqueEmail('taken-over');
    await api('POST', '/api/account/email', { email: next, currentPassword: STRONG_PASSWORD });
    await deliverQueuedEmails(ctx, mailer);
    await post('/api/auth/email-change/confirm', { token: mailer.token(next, '/confirm-email') });
    const other = await login(next, STRONG_PASSWORD);
    expect(other.statusCode).toBe(200);
    await deliverQueuedEmails(ctx, mailer);
    // The notice to the previous address carries the undo link.
    const undo = mailer.token(email, '/undo-email-change');
    expect(mailer.last(email).text).toContain('7 days');

    const res = await post('/api/auth/email-change/undo', { token: undo });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ status: 'email_restored', email, mfaTurnedOff: false });
    // Every session ended, the one that made the change included.
    expect((await as(ctx.app, cookie)('GET', '/api/auth/me')).statusCode).toBe(401);
    const sessions = await ctx.owner.query(
      'select 1 from sessions s join users u on u.id = s.user_id where u.email = $1',
      [email],
    );
    expect(sessions.rowCount).toBe(0);
    expect((await login(next, STRONG_PASSWORD)).statusCode).toBe(401);
    // Whoever changed it knew the password: it no longer works, even with the
    // restored address. A reset link goes there and sets the next one.
    expect((await login(email, STRONG_PASSWORD)).statusCode).toBe(401);
    mailer.sent.length = 0;
    await deliverQueuedEmails(ctx, mailer);
    const reset = await post('/api/auth/password-reset/confirm', {
      token: mailer.token(email, '/reset-password'),
      password: NEW_PASSWORD,
    });
    expect(reset.statusCode, reset.body).toBeLessThan(300);
    expect((await login(email, NEW_PASSWORD)).statusCode).toBe(200);
    expect((await audit('auth.email_change_undone'))[0]!.metadata).toEqual({
      from: next,
      to: email,
      mfaTurnedOff: false,
    });
    // Used once.
    const again = await post('/api/auth/email-change/undo', { token: undo });
    expect(again.json().error.code).toBe('TOKEN_INVALID');
    // An undo token is not a confirm token, nor the reverse.
    expect((await post('/api/auth/email-change/confirm', { token: undo })).json().error.code).toBe(
      'TOKEN_INVALID',
    );
  });

  it("keeps the owner's link through a second change, and kills the links of later changes (AUD-387 review)", async () => {
    const { api, email } = await signedIn();
    const b = uniqueEmail('attacker-b');
    const c = uniqueEmail('attacker-c');
    const change = async (from: string, to: string) => {
      const me = as(ctx.app, sessionCookie(await login(from, STRONG_PASSWORD)));
      await me('POST', '/api/account/email', { email: to, currentPassword: STRONG_PASSWORD });
      await deliverQueuedEmails(ctx, mailer);
      await post('/api/auth/email-change/confirm', { token: mailer.token(to, '/confirm-email') });
      await deliverQueuedEmails(ctx, mailer);
    };
    void api;
    await change(email, b);
    const ownerUndo = mailer.token(email, '/undo-email-change');
    await change(b, c);
    const attackerUndo = mailer.token(b, '/undo-email-change');
    // The attacker undoes to B first: that does not void the owner's older link.
    expect((await post('/api/auth/email-change/undo', { token: attackerUndo })).statusCode).toBe(
      200,
    );
    const res = await post('/api/auth/email-change/undo', { token: ownerUndo });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().email).toBe(email);
  });

  it('voids links for later changes once an earlier one is undone, and sends none late (AUD-387 review)', async () => {
    const { email } = await signedIn();
    const b = uniqueEmail('late-b');
    const c = uniqueEmail('late-c');
    const me = as(ctx.app, sessionCookie(await login(email, STRONG_PASSWORD)));
    await me('POST', '/api/account/email', { email: b, currentPassword: STRONG_PASSWORD });
    await deliverQueuedEmails(ctx, mailer);
    await post('/api/auth/email-change/confirm', { token: mailer.token(b, '/confirm-email') });
    await deliverQueuedEmails(ctx, mailer);
    const ownerUndo = mailer.token(email, '/undo-email-change');
    // B -> C is confirmed, but its notice (with an undo link for B) is still queued.
    const asB = as(ctx.app, sessionCookie(await login(b, STRONG_PASSWORD)));
    await asB('POST', '/api/account/email', { email: c, currentPassword: STRONG_PASSWORD });
    await deliverQueuedEmails(ctx, mailer);
    await post('/api/auth/email-change/confirm', { token: mailer.token(c, '/confirm-email') });
    expect((await post('/api/auth/email-change/undo', { token: ownerUndo })).statusCode).toBe(200);
    mailer.sent.length = 0;
    await deliverQueuedEmails(ctx, mailer);
    // The late notice to B is not sent: no undo link reaches an address the account left.
    expect(mailer.sent.filter((m) => m.to === b)).toHaveLength(0);
    const live = await ctx.owner.query(
      `select 1 from user_tokens t join users u on u.id = t.user_id
       where u.email = $1 and t.purpose = 'email_change_undo' and t.used_at is null`,
      [email],
    );
    expect(live.rowCount).toBe(0);
  });

  it("turns off two-factor set up around the change, keeps the owner's older one, and refuses locked accounts (AUD-387 review)", async () => {
    const moved = async () => {
      const account = await signedIn();
      const next = uniqueEmail('mfa-move');
      await account.api('POST', '/api/account/email', {
        email: next,
        currentPassword: STRONG_PASSWORD,
      });
      await deliverQueuedEmails(ctx, mailer);
      await post('/api/auth/email-change/confirm', { token: mailer.token(next, '/confirm-email') });
      await deliverQueuedEmails(ctx, mailer);
      return { ...account, undo: mailer.token(account.email, '/undo-email-change') };
    };
    const mfaOn = async (userId: string, since: string) => {
      await ctx.owner.query(
        `update users set mfa_enabled_at = now() - $2::interval where id = $1`,
        [userId, since],
      );
      await ctx.owner.query(
        `insert into user_mfa (user_id, totp_secret, confirmed_at) values ($1, '\\x00', now())`,
        [userId],
      );
    };
    const mfaState = async (userId: string) =>
      (
        await ctx.owner.query<{ on: boolean; n: number }>(
          `select u.mfa_enabled_at is not null as on,
                  (select count(*)::int from user_mfa m where m.user_id = u.id) as n
           from users u where u.id = $1`,
          [userId],
        )
      ).rows[0];
    // Turned on after the change (by whoever made it): turned off by the undo.
    const recent = await moved();
    await mfaOn(recent.me.user.id, '0 seconds');
    const off = await post('/api/auth/email-change/undo', { token: recent.undo });
    expect(off.json().mfaTurnedOff).toBe(true);
    expect(await mfaState(recent.me.user.id)).toEqual({ on: false, n: 0 });

    // The owner's own, from long before: kept.
    const old = await moved();
    await mfaOn(old.me.user.id, '30 days');
    const kept = await post('/api/auth/email-change/undo', { token: old.undo });
    expect(kept.json().mfaTurnedOff).toBe(false);
    expect(await mfaState(old.me.user.id)).toEqual({ on: true, n: 1 });

    // A locked account moves nowhere.
    const locked = await moved();
    await ctx.owner.query('update users set locked_at = now() where id = $1', [locked.me.user.id]);
    const refused = await post('/api/auth/email-change/undo', { token: locked.undo });
    expect(refused.json().error.code).toBe('TOKEN_INVALID');
  });

  it('cannot turn two-factor off outside an undo (AUD-387 review)', async () => {
    const { me } = await signedIn();
    await expect(
      ctx.database.pool.query('select app_mfa_clear_for_undo($1)', [me.user.id]),
    ).rejects.toThrow(/no undo link was used/);
  });

  it('refuses to undo onto an address another account now uses (AUD-387)', async () => {
    const { api, email } = await signedIn();
    const next = uniqueEmail('moved-away');
    await api('POST', '/api/account/email', { email: next, currentPassword: STRONG_PASSWORD });
    await deliverQueuedEmails(ctx, mailer);
    await post('/api/auth/email-change/confirm', { token: mailer.token(next, '/confirm-email') });
    await deliverQueuedEmails(ctx, mailer);
    const undo = mailer.token(email, '/undo-email-change');
    // Someone registers the freed address meanwhile.
    await register(ctx.app, { email });
    const res = await post('/api/auth/email-change/undo', { token: undo });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('EMAIL_TAKEN');
  });

  it('keeps only the newest link working, and a cancelled change has none', async () => {
    const { api } = await signedIn();
    const first = uniqueEmail('first');
    const second = uniqueEmail('second');
    await api('POST', '/api/account/email', { email: first, currentPassword: STRONG_PASSWORD });
    await deliverQueuedEmails(ctx, mailer);
    const firstToken = mailer.token(first, '/confirm-email');
    await api('POST', '/api/account/email', { email: second, currentPassword: STRONG_PASSWORD });
    await deliverQueuedEmails(ctx, mailer);
    const secondToken = mailer.token(second, '/confirm-email');
    expect((await post('/api/auth/email-change/confirm', { token: firstToken })).statusCode).toBe(
      400,
    );

    const cancel = await api('DELETE', '/api/account/email');
    expect(cancel.statusCode).toBe(204);
    expect(await audit('auth.email_change_cancelled')).toHaveLength(1);
    expect((await api('GET', '/api/auth/me')).json<MeResponse>().user.pendingEmail).toBeNull();
    expect((await post('/api/auth/email-change/confirm', { token: secondToken })).statusCode).toBe(
      400,
    );
  });

  it('voids links sent to the old address once it changes', async () => {
    const { api, email, cookie } = await signedIn();
    await as(ctx.app, cookie)('POST', '/api/auth/verify-email/resend');
    await deliverQueuedEmails(ctx, mailer);
    const verify = mailer.token(email, '/verify-email');
    await post('/api/auth/password-reset/request', { email });
    await deliverQueuedEmails(ctx, mailer);
    const reset = mailer.token(email, '/reset-password');
    const next = uniqueEmail('moved');
    await api('POST', '/api/account/email', { email: next, currentPassword: STRONG_PASSWORD });
    await deliverQueuedEmails(ctx, mailer);
    await post('/api/auth/email-change/confirm', { token: mailer.token(next, '/confirm-email') });
    const res = await post('/api/auth/password-reset/confirm', {
      token: reset,
      password: NEW_PASSWORD,
    });
    expect(res.statusCode).toBe(400);
    expect((await post('/api/auth/verify-email', { token: verify })).statusCode).toBe(400);
  });

  it('is cancelled by a password reset or change, so the link already sent dies (AUD-389)', async () => {
    for (const how of ['reset', 'change'] as const) {
      const { api, email } = await signedIn();
      const next = uniqueEmail(`attacker-${how}`);
      await api('POST', '/api/account/email', { email: next, currentPassword: STRONG_PASSWORD });
      await deliverQueuedEmails(ctx, mailer);
      const token = mailer.token(next, '/confirm-email');
      if (how === 'reset') {
        await post('/api/auth/password-reset/request', { email });
        await deliverQueuedEmails(ctx, mailer);
        const reset = await post('/api/auth/password-reset/confirm', {
          token: mailer.token(email, '/reset-password'),
          password: NEW_PASSWORD,
        });
        expect(reset.statusCode).toBe(200);
      } else {
        const changed = await api('POST', '/api/account/password', {
          currentPassword: STRONG_PASSWORD,
          newPassword: NEW_PASSWORD,
        });
        expect(changed.statusCode).toBe(200);
      }
      const confirm = await post('/api/auth/email-change/confirm', { token });
      expect(confirm.statusCode, how).toBe(400);
      expect((await login(email, NEW_PASSWORD)).statusCode, how).toBe(200);
    }
  });

  it('refuses a link for a locked account, an expired request, or an address no longer pending', async () => {
    const setup = async (label: string) => {
      const account = await signedIn();
      const next = uniqueEmail(label);
      await account.api('POST', '/api/account/email', {
        email: next,
        currentPassword: STRONG_PASSWORD,
      });
      await deliverQueuedEmails(ctx, mailer);
      return { ...account, token: mailer.token(next, '/confirm-email') };
    };
    const confirm = (token: string) => post('/api/auth/email-change/confirm', { token });

    const locked = await setup('locked');
    await ctx.owner.query('update users set locked_at = now() where id = $1', [locked.me.user.id]);
    expect((await confirm(locked.token)).statusCode).toBe(400);

    const expired = await setup('expired');
    await ctx.owner.query(
      "update users set pending_email_expires_at = now() - interval '1 minute' where id = $1",
      [expired.me.user.id],
    );
    // No longer offered, and its link no longer works.
    const me = (await expired.api('GET', '/api/auth/me')).json<MeResponse>();
    expect(me.user.pendingEmail).toBeNull();
    expect((await confirm(expired.token)).statusCode).toBe(400);

    // A link confirms only the address it was sent to (AUD-393).
    const moved = await setup('original');
    await ctx.owner.query('update users set pending_email = $2 where id = $1', [
      moved.me.user.id,
      uniqueEmail('unproven'),
    ]);
    expect((await confirm(moved.token)).statusCode).toBe(400);
  });

  it('answers the same for an address another account uses, and tells that address', async () => {
    const taken = await register(ctx.app);
    const { api, email } = await signedIn();
    const res = await api('POST', '/api/account/email', {
      email: taken.email,
      currentPassword: STRONG_PASSWORD,
    });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ status: 'sent' });
    mailer.sent.length = 0;
    await deliverQueuedEmails(ctx, mailer);
    const notice = mailer.last(taken.email);
    expect(notice.subject).toBe('This address already has a Mailora account');
    expect(notice.text).not.toContain('/confirm-email');
    expect(notice.text).not.toContain(email);
    // Still pending, exactly like an address with no account, until it expires.
    const me = (await api('GET', '/api/auth/me')).json<MeResponse>();
    expect(me.user).toMatchObject({ email, pendingEmail: taken.email });
  });

  it('refuses the link if another account took the address meanwhile', async () => {
    const { api, email } = await signedIn();
    const next = uniqueEmail('contested');
    await api('POST', '/api/account/email', { email: next, currentPassword: STRONG_PASSWORD });
    await deliverQueuedEmails(ctx, mailer);
    const token = mailer.token(next, '/confirm-email');
    await register(ctx.app, { email: next });
    const res = await post('/api/auth/email-change/confirm', { token });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('EMAIL_TAKEN');
    expect((await api('GET', '/api/auth/me')).json<MeResponse>().user.email).toBe(email);
  });
});

describe('organisation rename', () => {
  it('renames the active organisation, keeps its slug, and records it', async () => {
    const { api, me } = await signedIn();
    const before = me.activeOrganisation!;
    const res = await api('PATCH', '/api/organisation', {
      organisationId: before.id,
      name: 'Renamed Ltd',
    });
    expect(res.statusCode, res.body).toBe(200);
    const after = res.json<MeResponse>().activeOrganisation!;
    expect(after).toMatchObject({ id: before.id, name: 'Renamed Ltd', slug: before.slug });
    expect((await audit('organisation.renamed'))[0]!.metadata).toEqual({
      from: before.name,
      to: 'Renamed Ltd',
    });
    expect(
      (await api('PATCH', '/api/organisation', { organisationId: before.id, name: 'x' }))
        .statusCode,
    ).toBe(400);
  });

  it('refuses to rename an organisation other than the active one (another tab switched)', async () => {
    const { api, me } = await signedIn();
    const first = me.activeOrganisation!;
    const created = await api('POST', '/api/organisations', { name: 'Second Org' });
    const second = created.json<MeResponse>().activeOrganisation!;
    const res = await api('PATCH', '/api/organisation', {
      organisationId: first.id,
      name: 'Meant For First',
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('ORGANISATION_SWITCHED');
    const names = await ctx.owner.query<{ name: string }>(
      'select name from organisations where id = any($1)',
      [[first.id, second.id]],
    );
    expect(names.rows.map((r) => r.name).sort()).toEqual([first.name, 'Second Org'].sort());
  });

  it('is for owners and administrators only', async () => {
    const manager = await memberWithRole(ctx, 'marketing_manager');
    const res = await manager.api('PATCH', '/api/organisation', {
      organisationId: manager.owner.orgId,
      name: 'Taken Over',
    });
    expect(res.statusCode).toBe(403);
    const admin = await memberWithRole(ctx, 'admin');
    const renamed = await admin.api('PATCH', '/api/organisation', {
      organisationId: admin.owner.orgId,
      name: 'By Admin',
    });
    expect(renamed.statusCode).toBe(200);
  });
});
