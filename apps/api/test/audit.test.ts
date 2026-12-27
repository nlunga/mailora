import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AuditPage } from '@mailora/shared';
import { as, createTestContext, resetDatabase, type TestContext } from './helpers.js';
import { memberWithRole, tenant, type Tenant } from './tenant-helpers.js';

/** The organisation's audit log (slice A). */
let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx.close());
beforeEach(async () => resetDatabase(ctx.owner));

const page = async (t: Tenant, query = '') => {
  const res = await t.api('GET', `/api/organisation/audit${query}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json<AuditPage>();
};

async function row(
  orgId: string,
  action: string,
  at: string,
  extra: { actor?: string | null; staff?: boolean; metadata?: object; ip?: string } = {},
) {
  await ctx.owner.query(
    `insert into audit_logs (organisation_id, actor_user_id, action, metadata, ip_address,
       is_platform_action, created_at)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [
      orgId,
      extra.actor ?? null,
      action,
      JSON.stringify(extra.metadata ?? {}),
      extra.ip ?? null,
      extra.staff ?? false,
      at,
    ],
  );
}

describe('audit log', () => {
  it('lists what happened in the organisation, newest first, in words, with who did it', async () => {
    const t = await tenant(ctx);
    const created = await t.api('POST', '/api/audiences', { name: 'Newsletter' });
    expect(created.statusCode).toBe(201);
    const { items, nextCursor } = await page(t);
    expect(nextCursor).toBeNull();
    const audience = items.find((i) => i.action === 'audience.created')!;
    expect(audience).toMatchObject({
      actorKind: 'member',
      label: 'Audience created',
      category: 'contacts',
      byStaff: false,
      actor: { userId: t.userId, email: t.email },
      targetType: 'audience',
    });
    expect(items[0]!.createdAt >= items[items.length - 1]!.createdAt).toBe(true);
  });

  it('pages without skipping or repeating rows that share a time', async () => {
    const t = await tenant(ctx);
    await ctx.owner.query('delete from audit_logs where organisation_id = $1', [t.orgId]);
    const same = '2026-12-01T10:00:00.123456Z';
    for (const action of ['segment.created', 'segment.updated', 'segment.deleted']) {
      await row(t.orgId, action, same);
    }
    await row(t.orgId, 'campaign.created', '2026-12-02T10:00:00Z');
    await row(t.orgId, 'contact.deleted', '2026-11-30T10:00:00Z');
    const seen: string[] = [];
    let cursor: string | null = '';
    while (cursor !== null) {
      const p: AuditPage = await page(t, `?limit=2${cursor ? `&cursor=${cursor}` : ''}`);
      seen.push(...p.items.map((i) => i.action));
      cursor = p.nextCursor;
    }
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
    expect(seen[0]).toBe('campaign.created');
    expect(seen[4]).toBe('contact.deleted');
  });

  it('filters by category, member and dates', async () => {
    const t = await tenant(ctx);
    await ctx.owner.query('delete from audit_logs where organisation_id = $1', [t.orgId]);
    await row(t.orgId, 'campaign.created', '2026-12-02T10:00:00Z', { actor: t.userId });
    await row(t.orgId, 'contact.deleted', '2026-12-05T10:00:00Z');
    await row(t.orgId, 'custom_field.deleted', '2026-12-06T10:00:00Z');
    // "_" in a prefix is matched literally, not as LIKE's any-character.
    await row(t.orgId, 'customxfield.thing', '2026-12-06T11:00:00Z');
    const contacts = await page(t, '?category=contacts');
    expect(contacts.items.map((i) => i.action).sort()).toEqual([
      'contact.deleted',
      'custom_field.deleted',
    ]);
    const mine = await page(t, `?actorUserId=${t.userId}`);
    expect(mine.items.map((i) => i.action)).toEqual(['campaign.created']);
    const dated = await page(t, '?from=2026-12-05&to=2026-12-05');
    expect(dated.items.map((i) => i.action)).toEqual(['contact.deleted']);
    const unknown = (await page(t)).items.find((i) => i.action === 'customxfield.thing')!;
    expect(unknown).toMatchObject({ label: 'Customxfield thing', category: null });

    expect(
      (await t.api('GET', '/api/organisation/audit?from=2026-12-06&to=2026-12-01')).statusCode,
    ).toBe(400);
    // Impossible days are refused, not rolled over into a database error.
    for (const day of ['2026-02-31', '0000-01-01', '2026-13-01']) {
      const res = await t.api('GET', `/api/organisation/audit?from=${day}`);
      expect(res.statusCode, day).toBe(400);
    }
    expect((await t.api('GET', '/api/organisation/audit?category=everything')).statusCode).toBe(
      400,
    );
  });

  it('filters by whole UTC days whatever the database time zone', async () => {
    const t = await tenant(ctx);
    await ctx.owner.query('delete from audit_logs where organisation_id = $1', [t.orgId]);
    await row(t.orgId, 'segment.created', '2026-12-04T23:30:00Z');
    await row(t.orgId, 'segment.updated', '2026-12-05T00:30:00Z');
    await row(t.orgId, 'segment.deleted', '2026-12-05T23:30:00Z');
    await row(t.orgId, 'campaign.created', '2026-12-06T00:30:00Z');
    const day = await page(t, '?from=2026-12-05&to=2026-12-05');
    expect(day.items.map((i) => i.action).sort()).toEqual(['segment.deleted', 'segment.updated']);
    // The same in a session far from UTC (as a database left on local time would be).
    for (const zone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
      const url = new URL(process.env.DATABASE_URL!);
      url.searchParams.set('options', `-c timezone=${zone}`);
      const fresh = await createTestContext({ DATABASE_URL: url.toString() });
      try {
        const res = await as(fresh.app, t.cookie)(
          'GET',
          '/api/organisation/audit?from=2026-12-05&to=2026-12-05',
        );
        expect(res.statusCode, res.body).toBe(200);
        expect(
          res
            .json<AuditPage>()
            .items.map((i) => i.action)
            .sort(),
          zone,
        ).toEqual(['segment.deleted', 'segment.updated']);
      } finally {
        await fresh.close();
      }
    }
  });

  it('says who did it: a member, a former member, an API key, someone outside, or Mailora', async () => {
    const t = await tenant(ctx);
    const outsider = await tenant(ctx, 'Gone');
    await ctx.owner.query('delete from audit_logs where organisation_id = $1', [t.orgId]);
    const key = (
      await ctx.owner.query<{ id: string }>(
        `insert into api_keys (organisation_id, name, prefix, key_hash, scopes)
         values ($1, 'Shop sync', 'abcdefgh', repeat('a', 64), '{contacts:write}') returning id`,
        [t.orgId],
      )
    ).rows[0]!.id;
    await row(t.orgId, 'contact.deleted', '2026-12-01T10:00:00Z', {
      metadata: { apiKeyId: key },
      ip: '198.51.100.4',
    });
    await row(t.orgId, 'contact.bulk_deleted', '2026-12-01T11:00:00Z', { ip: '198.51.100.5' });
    await row(t.orgId, 'campaign.completed', '2026-12-01T12:00:00Z');
    // Someone who is not (or no longer) a member: their current details stay theirs.
    await row(t.orgId, 'segment.deleted', '2026-12-01T13:00:00Z', { actor: outsider.userId });
    const { items } = await page(t);
    const by = (action: string) => items.find((i) => i.action === action)!;
    expect(by('contact.deleted')).toMatchObject({
      actorKind: 'api_key',
      apiKeyName: 'Shop sync',
      actor: null,
    });
    expect(by('contact.bulk_deleted')).toMatchObject({ actorKind: 'outside', actor: null });
    expect(by('campaign.completed')).toMatchObject({ actorKind: 'system', actor: null });
    expect(by('segment.deleted')).toMatchObject({ actorKind: 'former_member', actor: null });
    expect(JSON.stringify(items)).not.toContain(outsider.email);
  });

  it('shows staff actions without the administrator, their reason or address', async () => {
    const t = await tenant(ctx);
    const admin = await tenant(ctx, 'Staff');
    await row(t.orgId, 'admin.organisation_suspended', '2026-12-03T10:00:00Z', {
      actor: admin.userId,
      staff: true,
      metadata: { reason: 'Internal note about this customer' },
      ip: '203.0.113.9',
    });
    const entry = (await page(t)).items.find((i) => i.action === 'admin.organisation_suspended')!;
    expect(entry).toMatchObject({
      byStaff: true,
      actor: null,
      metadata: {},
      ipAddress: null,
      category: 'staff',
      label: 'Organisation suspended by Mailora staff',
    });
    expect(JSON.stringify(await page(t))).not.toContain('Internal note');
    expect(JSON.stringify(await page(t))).not.toContain(admin.email);
    // The staff filter finds it; filtering by that administrator as a member does not.
    expect((await page(t, '?category=staff')).items).toHaveLength(1);
    // A platform action not named admin.* is still a staff action, and in no other category.
    await row(t.orgId, 'contact.deleted', '2026-12-03T11:00:00Z', {
      actor: admin.userId,
      staff: true,
      metadata: { reason: 'Second internal note' },
    });
    const flagged = (await page(t)).items.find((i) => i.action === 'contact.deleted')!;
    expect(flagged).toMatchObject({ byStaff: true, actorKind: 'staff', metadata: {}, actor: null });
    expect((await page(t, '?category=contacts')).items.some((i) => i.byStaff)).toBe(false);
    expect((await page(t, '?category=staff')).items).toHaveLength(2);
    expect((await page(t, `?actorUserId=${admin.userId}`)).items).toHaveLength(0);
  });

  it("is only for those who may read it, and never shows another organisation's rows", async () => {
    const { owner, api: analyst } = await memberWithRole(ctx, 'analyst');
    expect((await analyst('GET', '/api/organisation/audit')).statusCode).toBe(403);
    const other = await tenant(ctx, 'Other');
    await row(other.orgId, 'campaign.deleted', '2026-12-04T10:00:00Z', {
      metadata: { name: 'Secret launch' },
    });
    const mine = await page(owner);
    expect(JSON.stringify(mine)).not.toContain('Secret launch');
    expect(mine.items.every((i) => i.action !== 'campaign.deleted')).toBe(true);
  });

  it('refuses a tampered cursor', async () => {
    const t = await tenant(ctx);
    const bad = Buffer.from(JSON.stringify(['not a time', '1'])).toString('base64url');
    const uuidId = Buffer.from(
      JSON.stringify(['2026-12-01 10:00:00+00', '11111111-1111-4111-8111-111111111111']),
    ).toString('base64url');
    for (const cursor of [bad, uuidId, 'garbage']) {
      const res = await t.api('GET', `/api/organisation/audit?cursor=${cursor}`);
      expect(res.statusCode).toBe(400);
      expect(res.json<{ error: { code: string } }>().error.code).toBe('INVALID_CURSOR');
    }
  });
});
