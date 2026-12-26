/** Tenants and members with roles, for API tests of organisation-owned resources. */
import { expect } from 'vitest';
import type { OrganisationRole } from '@mailora/shared';
import {
  MemoryMailer,
  ORIGIN,
  STRONG_PASSWORD,
  as,
  deliverQueuedEmails,
  register,
  sessionCookie,
  uniqueEmail,
  type TestContext,
} from './helpers.js';

export async function tenant(ctx: TestContext, name = 'Alice') {
  const r = await register(ctx.app, { name, organisationName: `${name} Org` });
  return {
    ...r,
    orgId: r.me.activeOrganisation!.id,
    userId: r.me.user.id,
    api: as(ctx.app, r.cookie),
  };
}
export type Tenant = Awaited<ReturnType<typeof tenant>>;

/** An organisation owner and a second member who joined with `role`. */
export async function memberWithRole(ctx: TestContext, role: OrganisationRole) {
  const owner = await tenant(ctx, 'Olive');
  await ctx.owner.query('update users set email_verified_at = now() where id = $1', [owner.userId]);
  const email = uniqueEmail(role);
  await owner.api('POST', '/api/organisation/invitations', { email, role });
  const mailer = new MemoryMailer();
  await deliverQueuedEmails(ctx, mailer);
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/invitations/accept-new',
    headers: { origin: ORIGIN },
    payload: { token: mailer.token(email, '/invite'), name: 'Member', password: STRONG_PASSWORD },
  });
  expect(res.statusCode, res.body).toBe(201);
  const cookie = sessionCookie(res);
  return { owner, cookie, api: as(ctx.app, cookie) };
}
