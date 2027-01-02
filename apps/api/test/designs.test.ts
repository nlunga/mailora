import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  DESIGN_LIMITS,
  starterDocument,
  type DesignDetail,
  type DesignSaved,
  type DesignSummary,
  type OrganisationRole,
} from '@mailora/shared';
import { sql } from 'drizzle-orm';
import { withTenant } from '../src/db/tenant.js';
import { handleCampaignTestEmail } from '../src/jobs/campaigns.js';
import { QUEUES, type CampaignTestEmailJob } from '../src/jobs/queue.js';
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
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx.close());
beforeEach(async () => resetDatabase(ctx.owner));

async function tenant(name = 'Alice') {
  const r = await register(ctx.app, { name, organisationName: `${name} Org` });
  return {
    ...r,
    orgId: r.me.activeOrganisation!.id,
    userId: r.me.user.id,
    api: as(ctx.app, r.cookie),
  };
}
type Tenant = Awaited<ReturnType<typeof tenant>>;

async function create(t: Tenant, body: Record<string, unknown> = { name: 'Welcome' }) {
  const res = await t.api('POST', '/api/designs', body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json<{ id: string }>().id;
}

async function detail(t: Tenant, id: string) {
  const res = await t.api('GET', `/api/designs/${id}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json<DesignDetail>();
}

describe('email designs', () => {
  it('creates a design from the starter document and lists it', async () => {
    const t = await tenant();
    const id = await create(t);
    const d = await detail(t, id);
    expect(d).toMatchObject({
      id,
      name: 'Welcome',
      revision: 1,
      updatedBy: { id: t.userId, name: 'Alice' },
    });
    expect(d.document).toEqual(starterDocument());
    expect(d.rowCount).toBe(starterDocument().rows.length);

    const list = await t.api('GET', '/api/designs');
    const designs = list.json<{ designs: DesignSummary[] }>().designs;
    expect(designs).toHaveLength(1);
    expect(designs[0]).not.toHaveProperty('document');
    expect(designs[0]!.rowCount).toBe(d.rowCount);
  });

  it('saves with revision checks so concurrent edits are not lost', async () => {
    const t = await tenant();
    const id = await create(t);
    const doc = starterDocument();
    doc.settings.preheader = 'First edit';

    const first = await t.api('PUT', `/api/designs/${id}`, { revision: 1, document: doc });
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json<DesignSaved>().revision).toBe(2);

    // A second tab still on revision 1 cannot overwrite the first edit.
    const stale = await t.api('PUT', `/api/designs/${id}`, {
      revision: 1,
      document: starterDocument(),
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('REVISION_CONFLICT');
    expect((await detail(t, id)).document.settings.preheader).toBe('First edit');

    const renamed = await t.api('PUT', `/api/designs/${id}`, { revision: 2, name: 'Hello' });
    expect(renamed.json<DesignSaved>().revision).toBe(3);
    const d = await detail(t, id);
    expect(d.name).toBe('Hello');
    expect(d.document.settings.preheader).toBe('First edit');
  });

  it('lets exactly one of several simultaneous saves of one revision win', async () => {
    const t = await tenant();
    const id = await create(t);
    const results = await Promise.all(
      [1, 2, 3, 4].map((n) => {
        const doc = starterDocument();
        doc.settings.preheader = `Edit ${n}`;
        return t.api('PUT', `/api/designs/${id}`, { revision: 1, document: doc });
      }),
    );
    const codes = results.map((r) => r.statusCode).sort();
    expect(codes).toEqual([200, 409, 409, 409]);
    expect((await detail(t, id)).revision).toBe(2);
  });

  it('refuses a stale save even when another transaction changes the row mid-request', async () => {
    const t = await tenant();
    const id = await create(t);
    // Another connection holds the row and bumps the revision while the PUT waits.
    const other = await ctx.owner.connect();
    try {
      await other.query('begin');
      await other.query('select id from email_designs where id = $1 for update', [id]);
      const pending = t.api('PUT', `/api/designs/${id}`, { revision: 1, name: 'Mine' });
      await new Promise((r) => setTimeout(r, 300));
      await other.query("update email_designs set revision = 2, name = 'Theirs' where id = $1", [
        id,
      ]);
      await other.query('commit');
      const res = await pending;
      expect(res.statusCode, res.body).toBe(409);
    } finally {
      other.release();
    }
    expect((await detail(t, id)).name).toBe('Theirs');
  });

  it('audits renames but not content saves', async () => {
    const t = await tenant();
    const id = await create(t);
    const doc = starterDocument();
    doc.settings.preheader = 'Changed';
    await t.api('PUT', `/api/designs/${id}`, { revision: 1, document: doc });
    await t.api('PUT', `/api/designs/${id}`, { revision: 2, name: 'Renamed' });
    await t.api('PUT', `/api/designs/${id}`, { revision: 3, name: 'Renamed' }); // unchanged name
    const audit = await ctx.owner.query<{ action: string; metadata: unknown }>(
      `select action, metadata from audit_logs where organisation_id = $1 and action like 'design.%' order by created_at`,
      [t.orgId],
    );
    expect(audit.rows).toEqual([
      { action: 'design.created', metadata: {} },
      { action: 'design.renamed', metadata: { from: 'Welcome', to: 'Renamed' } },
    ]);
  });

  it('rejects invalid documents with paths and unsafe links', async () => {
    const t = await tenant();
    const id = await create(t);
    const doc = starterDocument() as unknown as {
      rows: Array<{ columns: Array<{ blocks: Array<Record<string, unknown>> }> }>;
    };
    const button = doc.rows
      .flatMap((r) => r.columns)
      .flatMap((c) => c.blocks)
      .find((b) => b.type === 'button')!;
    button.href = 'javascript:alert(1)';
    const res = await t.api('PUT', `/api/designs/${id}`, { revision: 1, document: doc });
    expect(res.statusCode).toBe(400);
    expect(Object.keys(res.json().error.fieldErrors).join(' ')).toMatch(/blocks\.\d+\.href/);

    expect((await t.api('PUT', `/api/designs/${id}`, { revision: 1 })).statusCode).toBe(400);
    expect((await t.api('POST', '/api/designs', { name: ' ' })).statusCode).toBe(400);
    expect((await t.api('POST', '/api/designs', { name: 'a\u0000b' })).statusCode).toBe(400);
    expect(
      (await t.api('POST', '/api/designs', { name: 'x', document: { version: 2 } })).statusCode,
    ).toBe(400);
  });

  it('refuses a design too large to save with a clear error, not a body-limit failure', async () => {
    const t = await tenant();
    const doc = starterDocument();
    const column = doc.rows[0]!.columns[0]!;
    column.blocks = Array.from({ length: 11 }, (_, i) => ({
      id: `h${i}`,
      type: 'html' as const,
      html: 'x'.repeat(19_000),
      padding: column.blocks[0]!.padding,
    }));
    const res = await t.api('POST', '/api/designs', { name: 'Huge', document: doc });
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json().error.fieldErrors.document.join(' ')).toMatch(/too large/);
    // Just under the cap still fits in one request.
    column.blocks.length = 10;
    expect((await t.api('POST', '/api/designs', { name: 'Big', document: doc })).statusCode).toBe(
      201,
    );
  });

  it('duplicates and deletes designs, and audits them', async () => {
    const t = await tenant();
    const id = await create(t, { name: 'Launch' });
    const dup = await t.api('POST', `/api/designs/${id}/duplicate`, {});
    expect(dup.statusCode, dup.body).toBe(201);
    const copyId = dup.json<{ id: string }>().id;
    const copy = await detail(t, copyId);
    expect(copy.name).toBe('Launch (copy)');
    expect(copy.revision).toBe(1);
    expect(copy.document).toEqual((await detail(t, id)).document);

    expect((await t.api('DELETE', `/api/designs/${id}`)).statusCode).toBe(204);
    expect((await t.api('GET', `/api/designs/${id}`)).statusCode).toBe(404);
    expect((await t.api('DELETE', `/api/designs/${id}`)).statusCode).toBe(404);

    const audit = await ctx.owner.query<{ action: string }>(
      `select action from audit_logs where organisation_id = $1 and action like 'design.%' order by created_at`,
      [t.orgId],
    );
    expect(audit.rows.map((r) => r.action)).toEqual([
      'design.created',
      'design.duplicated',
      'design.deleted',
    ]);
  });

  it('enforces the per-organisation limit', async () => {
    const t = await tenant();
    const id = await create(t);
    await ctx.owner.query(
      `insert into email_designs (organisation_id, name, document)
       select organisation_id, 'Bulk ' || n, document from email_designs, generate_series(2, $2) n
       where id = $1`,
      [id, DESIGN_LIMITS.designs],
    );
    const res = await t.api('POST', '/api/designs', { name: 'One more' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('LIMIT_REACHED');
    expect((await t.api('POST', `/api/designs/${id}/duplicate`, {})).statusCode).toBe(409);
  });

  it("never shows or changes another organisation's designs", async () => {
    const a = await tenant('Alice');
    const b = await tenant('Bob');
    const id = await create(a);
    expect((await b.api('GET', `/api/designs/${id}`)).statusCode).toBe(404);
    expect(
      (await b.api('PUT', `/api/designs/${id}`, { revision: 1, name: 'Mine' })).statusCode,
    ).toBe(404);
    expect((await b.api('POST', `/api/designs/${id}/duplicate`, {})).statusCode).toBe(404);
    expect((await b.api('DELETE', `/api/designs/${id}`)).statusCode).toBe(404);
    expect((await b.api('GET', '/api/designs')).json().designs).toEqual([]);
    expect((await detail(a, id)).name).toBe('Welcome');

    // Row-level security: even unfiltered SQL in Bob's tenant sees nothing.
    const rows = await withTenant(
      ctx.database.db,
      { organisationId: b.orgId, userId: b.userId },
      (tx) => tx.execute(sql`select id from email_designs`),
    );
    expect(rows.rows).toEqual([]);
  });

  async function memberWithRole(role: OrganisationRole) {
    const owner = await tenant('Olive');
    await ctx.owner.query('update users set email_verified_at = now() where id = $1', [
      owner.userId,
    ]);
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
    return { owner, api: as(ctx.app, sessionCookie(res)) };
  }

  it('lets read-only members view designs but not change them; designers can edit', async () => {
    const viewer = await memberWithRole('read_only');
    const id = await create(viewer.owner);
    expect((await viewer.api('GET', '/api/designs')).statusCode).toBe(200);
    expect((await viewer.api('GET', `/api/designs/${id}`)).statusCode).toBe(200);
    expect((await viewer.api('POST', '/api/designs', { name: 'x' })).statusCode).toBe(403);
    expect(
      (await viewer.api('PUT', `/api/designs/${id}`, { revision: 1, name: 'x' })).statusCode,
    ).toBe(403);
    expect((await viewer.api('POST', `/api/designs/${id}/duplicate`, {})).statusCode).toBe(403);
    expect((await viewer.api('DELETE', `/api/designs/${id}`)).statusCode).toBe(403);

    await resetDatabase(ctx.owner);
    const designer = await memberWithRole('designer');
    const designId = await create(designer.owner);
    const saved = await designer.api('PUT', `/api/designs/${designId}`, {
      revision: 1,
      name: 'Edited by designer',
    });
    expect(saved.statusCode, saved.body).toBe(200);
  });

  it('requires a session', async () => {
    const res = await ctx.app.inject({
      method: 'GET',
      url: '/api/designs',
      headers: { origin: ORIGIN },
    });
    expect(res.statusCode).toBe(401);
  });
});

describe('test emails from the builder', () => {
  const testJobs = async () =>
    (
      await ctx.owner.query<{ data: CampaignTestEmailJob }>(
        `select data from pgboss.job where name = $1`,
        [QUEUES.campaignTestEmail.name],
      )
    ).rows.map((r) => r.data);

  it.each(['design', 'template'])('sends a saved %s to members, named after it', async (kind) => {
    const t = await tenant();
    const id = await create(t, { name: 'Spring news', kind });
    const res = await t.api('POST', `/api/designs/${id}/test`, { userIds: [t.userId] });
    expect(res.statusCode, res.body).toBe(202);
    expect(res.json()).toEqual({ sent: 1, remaining: 29 });
    const mailer = new MemoryMailer();
    const [job] = await testJobs();
    expect(
      await handleCampaignTestEmail({ db: ctx.database.db, mailer, appOrigin: ORIGIN }, job!),
    ).toEqual({ sent: 1, failed: 0 });
    const email = mailer.last(t.email);
    expect(email.subject).toBe('[Test] Spring news');
    expect(email.html).toContain('Alice Org');
    const audit = await ctx.owner.query(
      `select metadata from audit_logs where target_id = $1 and action = 'design.test_sent'`,
      [id],
    );
    expect(audit.rows).toEqual([{ metadata: { recipients: 1 } }]);
  });

  it('refuses other people, other organisations and roles that cannot edit', async () => {
    const t = await tenant();
    const id = await create(t);
    const other = await tenant('Bob');
    const stranger = await t.api('POST', `/api/designs/${id}/test`, { userIds: [other.userId] });
    expect(stranger.statusCode).toBe(400);
    const foreign = await other.api('POST', `/api/designs/${id}/test`, {
      userIds: [other.userId],
    });
    expect(foreign.statusCode).toBe(404);
    for (const [role, status] of [
      ['analyst', 403],
      ['designer', 202],
    ] as const) {
      await ctx.owner.query(`update memberships set role = $1 where user_id = $2`, [
        role,
        t.userId,
      ]);
      const res = await t.api('POST', `/api/designs/${id}/test`, { userIds: [t.userId] });
      expect(res.statusCode, role).toBe(status);
    }
    expect(await testJobs()).toHaveLength(1);
  });

  it("shares the hourly limit with campaigns, and leaves a campaign's email to its campaign", async () => {
    const t = await tenant();
    const id = await create(t);
    const made = await t.api('POST', '/api/campaigns', {
      name: 'Launch',
      source: { type: 'design', id },
    });
    expect(made.statusCode, made.body).toBe(201);
    const campaignId = made.json<{ id: string }>().id;
    const { designId } = (await t.api('GET', `/api/campaigns/${campaignId}`)).json<{
      designId: string;
    }>();
    const owned = await t.api('POST', `/api/designs/${designId}/test`, { userIds: [t.userId] });
    expect(owned.statusCode).toBe(409);
    expect(owned.json().error.code).toBe('CAMPAIGN_EMAIL');

    await ctx.owner.query(
      `insert into campaign_test_sends (organisation_id, campaign_id, user_ids, subject)
       select $1, $2, array[$3::uuid], 's' from generate_series(1, 30)`,
      [t.orgId, campaignId, t.userId],
    );
    const limited = await t.api('POST', `/api/designs/${id}/test`, { userIds: [t.userId] });
    expect(limited.statusCode).toBe(429);
    expect(limited.json().error.code).toBe('TEST_LIMIT');
  });

  it('drops a waiting test when its design is deleted', async () => {
    const t = await tenant();
    const id = await create(t);
    await t.api('POST', `/api/designs/${id}/test`, { userIds: [t.userId] });
    const del = await t.api('DELETE', `/api/designs/${id}`);
    expect(del.statusCode, del.body).toBe(204);
    const mailer = new MemoryMailer();
    const [job] = await testJobs();
    expect(
      await handleCampaignTestEmail({ db: ctx.database.db, mailer, appOrigin: ORIGIN }, job!),
    ).toEqual({ skipped: 'already sent or removed' });
    expect(mailer.sent).toHaveLength(0);
  });
});
