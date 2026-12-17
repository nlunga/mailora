import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import type { InvitationPreview, MeResponse, OrganisationRole } from '@mailora/shared';
import { withTenant } from '../src/db/tenant.js';
import { invitations } from '../src/db/schema/index.js';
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

const post = (url: string, payload: Record<string, unknown>, cookie?: string) =>
  ctx.app.inject({
    method: 'POST',
    url,
    headers: { origin: ORIGIN },
    payload,
    ...(cookie ? { cookies: { mailora_session: cookie } } : {}),
  });

/** Move an invitation's last activity past the resend cooldown. */
async function backdate(invitationId: string) {
  await ctx.owner.query(
    `update invitations set updated_at = now() - interval '5 minutes',
       last_sent_at = now() - interval '5 minutes' where id = $1`,
    [invitationId],
  );
}

async function owner(name = 'Olive') {
  const r = await register(ctx.app, { name, organisationName: `${name} Org` });
  await ctx.owner.query('update users set email_verified_at = now() where id = $1', [r.me.user.id]);
  return {
    ...r,
    orgId: r.me.activeOrganisation!.id,
    userId: r.me.user.id,
    api: as(ctx.app, r.cookie),
  };
}

/** Invite `email` as `role`; returns the invitation id and the emailed token. */
async function invite(api: ReturnType<typeof as>, email: string, role: OrganisationRole) {
  const res = await api('POST', '/api/organisation/invitations', { email, role });
  expect(res.statusCode, res.body).toBe(201);
  await deliverQueuedEmails(ctx, mailer);
  return { id: res.json<{ id: string }>().id, token: mailer.token(email, '/invite') };
}

/** Create an account via invitation and return its session. */
async function joinAsNew(token: string, name = 'Newcomer') {
  const res = await post('/api/invitations/accept-new', { token, name, password: STRONG_PASSWORD });
  expect(res.statusCode, res.body).toBe(201);
  return { cookie: sessionCookie(res), me: res.json<MeResponse>() };
}

describe('invitations', () => {
  it('invites a new person who creates an account and joins with the invited role', async () => {
    const o = await owner();
    const email = uniqueEmail('invitee');
    const { token } = await invite(o.api, email, 'designer');

    const message = mailer.last(email);
    expect(message.subject).toBe('Olive invited you to Olive Org on Mailora');
    expect(message.text).toContain('as Designer');

    const preview = await post('/api/invitations/preview', { token });
    expect(preview.statusCode).toBe(200);
    expect(preview.json<InvitationPreview>()).toMatchObject({
      organisationName: 'Olive Org',
      email,
      role: 'designer',
      inviterName: 'Olive',
      accountExists: false,
    });

    const { me } = await joinAsNew(token);
    expect(me.user.email).toBe(email);
    expect(me.user.emailVerified).toBe(true);
    expect(me.activeOrganisation).toMatchObject({ id: o.orgId, role: 'designer' });

    const pending = await o.api('GET', '/api/organisation/invitations');
    expect(pending.json().invitations).toHaveLength(0);
    const members = await o.api('GET', '/api/organisation/members');
    expect(
      members
        .json()
        .members.map((m: { role: string }) => m.role)
        .sort(),
    ).toEqual(['designer', 'owner']);

    // Single use.
    expect((await post('/api/invitations/preview', { token })).statusCode).toBe(404);
  });

  it('lets an existing user accept while signed in and switches them into the organisation', async () => {
    const o = await owner();
    const existing = await register(ctx.app, { name: 'Ezra', organisationName: 'Ezra Org' });
    const { token } = await invite(o.api, existing.email, 'analyst');

    const preview = await post('/api/invitations/preview', { token });
    expect(preview.json<InvitationPreview>().accountExists).toBe(true);

    const res = await post('/api/invitations/accept', { token }, existing.cookie);
    expect(res.statusCode, res.body).toBe(200);
    const me = res.json<MeResponse>();
    expect(me.activeOrganisation).toMatchObject({ id: o.orgId, role: 'analyst' });
    expect(me.organisations).toHaveLength(2);
  });

  it('refuses acceptance by a signed-in user with a different email', async () => {
    const o = await owner();
    const other = await register(ctx.app, { name: 'Mallory' });
    const { token } = await invite(o.api, uniqueEmail('intended'), 'admin');
    const res = await post('/api/invitations/accept', { token }, other.cookie);
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('INVITATION_EMAIL_MISMATCH');
    const members = await o.api('GET', '/api/organisation/members');
    expect(members.json().members).toHaveLength(1);
  });

  it('refuses to create a second account for an existing email', async () => {
    const o = await owner();
    const existing = await register(ctx.app, { name: 'Ezra' });
    const { token } = await invite(o.api, existing.email, 'analyst');
    const res = await post('/api/invitations/accept-new', {
      token,
      name: 'Imposter',
      password: STRONG_PASSWORD,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('ACCOUNT_EXISTS');
  });

  it('rejects revoked, expired and superseded invitation links alike', async () => {
    const o = await owner();
    const revokedEmail = uniqueEmail('revoked');
    const revoked = await invite(o.api, revokedEmail, 'designer');
    expect((await o.api('DELETE', `/api/organisation/invitations/${revoked.id}`)).statusCode).toBe(
      204,
    );
    expect((await post('/api/invitations/preview', { token: revoked.token })).statusCode).toBe(404);

    const expired = await invite(o.api, uniqueEmail('expired'), 'designer');
    await ctx.owner.query(
      `update invitations set expires_at = now() - interval '1 second' where id = $1`,
      [expired.id],
    );
    const expiredRes = await post('/api/invitations/accept-new', {
      token: expired.token,
      name: 'X Y',
      password: STRONG_PASSWORD,
    });
    expect(expiredRes.statusCode).toBe(404);
    expect(expiredRes.json().error.code).toBe('INVITATION_INVALID');

    const resentEmail = uniqueEmail('resent');
    const first = await invite(o.api, resentEmail, 'designer');
    const tooSoon = await o.api('POST', `/api/organisation/invitations/${first.id}/resend`);
    expect(tooSoon.statusCode).toBe(429);
    expect(tooSoon.json().error.code).toBe('RESEND_TOO_SOON');
    await backdate(first.id);
    expect(
      (await o.api('POST', `/api/organisation/invitations/${first.id}/resend`)).statusCode,
    ).toBe(202);
    await deliverQueuedEmails(ctx, mailer);
    const second = mailer.token(resentEmail, '/invite');
    expect(second).not.toBe(first.token);
    expect((await post('/api/invitations/preview', { token: first.token })).statusCode).toBe(404);
    expect((await post('/api/invitations/preview', { token: second })).statusCode).toBe(200);
  });

  it('rejects invitations into a suspended organisation', async () => {
    const o = await owner();
    const { token } = await invite(o.api, uniqueEmail(), 'designer');
    await ctx.owner.query(`update organisations set status = 'suspended' where id = $1`, [o.orgId]);
    expect((await post('/api/invitations/preview', { token })).statusCode).toBe(404);
  });

  it('refuses duplicate pending invitations and invitations to existing members', async () => {
    const o = await owner();
    const email = uniqueEmail();
    await invite(o.api, email, 'designer');
    const dup = await o.api('POST', '/api/organisation/invitations', { email, role: 'analyst' });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error.code).toBe('ALREADY_INVITED');

    const self = await o.api('POST', '/api/organisation/invitations', {
      email: o.email,
      role: 'admin',
    });
    expect(self.statusCode).toBe(409);
    expect(self.json().error.code).toBe('ALREADY_MEMBER');
  });

  it('enforces who may invite and which roles they may grant', async () => {
    const o = await owner();
    const admin = await joinAsNew(
      (await invite(o.api, uniqueEmail('admin'), 'admin')).token,
      'Ada Admin',
    );
    const analyst = await joinAsNew(
      (await invite(o.api, uniqueEmail('analyst'), 'analyst')).token,
      'Ann Analyst',
    );

    const adminInvitesOwner = await as(ctx.app, admin.cookie)(
      'POST',
      '/api/organisation/invitations',
      {
        email: uniqueEmail(),
        role: 'owner',
      },
    );
    expect(adminInvitesOwner.statusCode).toBe(403);
    const adminInvitesDesigner = await as(ctx.app, admin.cookie)(
      'POST',
      '/api/organisation/invitations',
      {
        email: uniqueEmail(),
        role: 'designer',
      },
    );
    expect(adminInvitesDesigner.statusCode).toBe(201);

    const analystApi = as(ctx.app, analyst.cookie);
    expect(
      (
        await analystApi('POST', '/api/organisation/invitations', {
          email: uniqueEmail(),
          role: 'read_only',
        })
      ).statusCode,
    ).toBe(403);
    // members:read allows listing.
    expect((await analystApi('GET', '/api/organisation/invitations')).statusCode).toBe(200);
  });

  it('keeps tokens and personal data out of the job queue', async () => {
    const o = await owner();
    const email = uniqueEmail();
    await o.api('POST', '/api/organisation/invitations', { email, role: 'designer' });
    const jobs = await ctx.owner.query<{ data: Record<string, unknown> }>(
      `select data from pgboss.job where name = 'email.platform' and data->>'kind' = 'invitation'`,
    );
    expect(jobs.rows).toHaveLength(1);
    expect(Object.keys(jobs.rows[0]!.data).sort()).toEqual([
      'invitationId',
      'kind',
      'organisationId',
    ]);
    expect(JSON.stringify(jobs.rows[0]!.data)).not.toContain(email);
  });
});

describe('invitations carry the inviter’s current authority', () => {
  it('stops working when the inviter is removed', async () => {
    const o = await owner();
    const admin = await joinAsNew(
      (await invite(o.api, uniqueEmail('admin'), 'admin')).token,
      'Ada Admin',
    );
    const adminApi = as(ctx.app, admin.cookie);
    const { token } = await invite(adminApi, uniqueEmail('crony'), 'admin');

    expect(
      (await o.api('DELETE', `/api/organisation/members/${admin.me.user.id}`)).statusCode,
    ).toBe(204);
    const res = await post('/api/invitations/accept-new', {
      token,
      name: 'Crony',
      password: STRONG_PASSWORD,
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('INVITATION_INVALID');
  });

  it('stops working when the inviter is demoted below the invited role', async () => {
    const o = await owner();
    const admin = await joinAsNew(
      (await invite(o.api, uniqueEmail('admin'), 'admin')).token,
      'Ada Admin',
    );
    const { token } = await invite(as(ctx.app, admin.cookie), uniqueEmail('crony'), 'designer');
    await o.api('PATCH', `/api/organisation/members/${admin.me.user.id}`, { role: 'analyst' });
    const res = await post('/api/invitations/accept-new', {
      token,
      name: 'Crony',
      password: STRONG_PASSWORD,
    });
    expect(res.statusCode).toBe(404);
    // No account was created by the failed attempt.
    const users = await ctx.owner.query(`select 1 from users where name = 'Crony'`);
    expect(users.rowCount).toBe(0);
  });
});

describe('invitation abuse controls', () => {
  it('requires a verified email address to send or resend invitations', async () => {
    const o = await owner();
    const { id } = await invite(o.api, uniqueEmail(), 'designer');
    await ctx.owner.query('update users set email_verified_at = null where id = $1', [o.userId]);

    const create = await o.api('POST', '/api/organisation/invitations', {
      email: uniqueEmail(),
      role: 'designer',
    });
    expect(create.statusCode).toBe(403);
    expect(create.json().error.code).toBe('EMAIL_NOT_VERIFIED');
    const resend = await o.api('POST', `/api/organisation/invitations/${id}/resend`);
    expect(resend.statusCode).toBe(403);
    expect(await deliverQueuedEmails(ctx, mailer)).toBe(0);
  });
});

describe('invitation tenant isolation', () => {
  it('cannot see, resend or revoke another organisation’s invitations', async () => {
    const alice = await owner('Alice');
    const bob = await owner('Bob');
    const { id } = await invite(alice.api, uniqueEmail(), 'designer');

    expect((await bob.api('GET', '/api/organisation/invitations')).json().invitations).toHaveLength(
      0,
    );
    expect((await bob.api('POST', `/api/organisation/invitations/${id}/resend`)).statusCode).toBe(
      404,
    );
    expect((await bob.api('DELETE', `/api/organisation/invitations/${id}`)).statusCode).toBe(404);
    const still = await alice.api('GET', '/api/organisation/invitations');
    expect(still.json().invitations).toHaveLength(1);
  });

  it('is enforced by RLS even without an application filter', async () => {
    const alice = await owner('Alice');
    const bob = await owner('Bob');
    await invite(alice.api, uniqueEmail(), 'designer');

    const seen = await withTenant(
      ctx.database.db,
      { organisationId: bob.orgId, userId: bob.userId },
      (tx) => tx.select({ id: invitations.id }).from(invitations),
    );
    expect(seen).toHaveLength(0);

    await expect(
      withTenant(ctx.database.db, { organisationId: bob.orgId, userId: bob.userId }, (tx) =>
        tx.insert(invitations).values({
          organisationId: alice.orgId,
          email: 'x@example.test',
          role: 'owner',
          expiresAt: new Date(Date.now() + 1000),
        }),
      ),
    ).rejects.toThrow();

    const noContext = await ctx.database.db.execute(
      sql`select count(*)::int as n from invitations`,
    );
    expect(noContext.rows[0]).toEqual({ n: 0 });
  });
});

describe('member management', () => {
  async function teamWithMember(role: OrganisationRole) {
    const o = await owner();
    const member = await joinAsNew(
      (await invite(o.api, uniqueEmail(role), role)).token,
      `M ${role}`,
    );
    return { o, member: { ...member, userId: member.me.user.id, api: as(ctx.app, member.cookie) } };
  }

  it('lets an owner change a member’s role, with an audit record', async () => {
    const { o, member } = await teamWithMember('designer');
    const res = await o.api('PATCH', `/api/organisation/members/${member.userId}`, {
      role: 'campaign_manager',
    });
    expect(res.statusCode, res.body).toBe(200);
    const me = await member.api('GET', '/api/auth/me');
    expect(me.json<MeResponse>().activeOrganisation?.role).toBe('campaign_manager');
    const audit = await ctx.owner.query(
      `select metadata from audit_logs where action = 'member.role_changed'`,
    );
    expect(audit.rows[0].metadata).toEqual({ from: 'designer', to: 'campaign_manager' });
  });

  it('stops admins from promoting to owner or changing an owner', async () => {
    const { o, member: admin } = await teamWithMember('admin');
    const designer = await joinAsNew((await invite(o.api, uniqueEmail('d'), 'designer')).token);
    expect(
      (
        await admin.api('PATCH', `/api/organisation/members/${designer.me.user.id}`, {
          role: 'owner',
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (await admin.api('PATCH', `/api/organisation/members/${o.userId}`, { role: 'read_only' }))
        .statusCode,
    ).toBe(403);
    expect((await admin.api('DELETE', `/api/organisation/members/${o.userId}`)).statusCode).toBe(
      403,
    );
    expect(
      (
        await admin.api('PATCH', `/api/organisation/members/${designer.me.user.id}`, {
          role: 'analyst',
        })
      ).statusCode,
    ).toBe(200);
  });

  it('refuses changes to your own role and members without members:manage', async () => {
    const { o, member } = await teamWithMember('analyst');
    expect(
      (await o.api('PATCH', `/api/organisation/members/${o.userId}`, { role: 'admin' })).statusCode,
    ).toBe(403);
    expect(
      (await member.api('PATCH', `/api/organisation/members/${o.userId}`, { role: 'read_only' }))
        .statusCode,
    ).toBe(403);
    expect((await member.api('DELETE', `/api/organisation/members/${o.userId}`)).statusCode).toBe(
      403,
    );
  });

  it('always keeps at least one owner', async () => {
    const { o, member } = await teamWithMember('owner');
    // Two owners: one may step down.
    expect(
      (await member.api('PATCH', `/api/organisation/members/${o.userId}`, { role: 'admin' }))
        .statusCode,
    ).toBe(200);
    // Now the member is the only owner and cannot be demoted or leave.
    const leave = await member.api('DELETE', `/api/organisation/members/${member.userId}`);
    expect(leave.statusCode).toBe(409);
    expect(leave.json().error.code).toBe('LAST_OWNER');
  });

  it('removes a member and lets members leave', async () => {
    const { o, member } = await teamWithMember('designer');
    const leaver = await joinAsNew((await invite(o.api, uniqueEmail('l'), 'analyst')).token);

    expect((await o.api('DELETE', `/api/organisation/members/${member.userId}`)).statusCode).toBe(
      204,
    );
    const removedMe = await member.api('GET', '/api/auth/me');
    expect(removedMe.json<MeResponse>().activeOrganisation).toBeNull();

    expect(
      (await as(ctx.app, leaver.cookie)('DELETE', `/api/organisation/members/${leaver.me.user.id}`))
        .statusCode,
    ).toBe(204);
    const members = await o.api('GET', '/api/organisation/members');
    expect(members.json().members).toHaveLength(1);
  });

  it('cannot manage members of another organisation', async () => {
    const { member } = await teamWithMember('designer');
    const bob = await owner('Bob');
    expect(
      (await bob.api('PATCH', `/api/organisation/members/${member.userId}`, { role: 'admin' }))
        .statusCode,
    ).toBe(404);
    expect((await bob.api('DELETE', `/api/organisation/members/${member.userId}`)).statusCode).toBe(
      404,
    );
  });
});
