import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type {
  ContactSummary,
  OrganisationRole,
  Page,
  SegmentDefinitionInput,
  SegmentDetail,
  SegmentPreview,
  SegmentSummary,
} from '@mailora/shared';
import { sql } from 'drizzle-orm';
import { withTenant } from '../src/db/tenant.js';
import { segmentTimeoutError, setSegmentTimeout } from '../src/modules/segments/service.js';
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
type Api = Tenant['api'];

async function created(api: Api, url: string, body: Record<string, unknown>): Promise<string> {
  const res = await api('POST', url, body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json<{ id: string }>().id;
}

/**
 * A small organisation covering every condition type:
 * - ada@alpha.io   Ada Lovelace, plan Pro, 40 seats, renews 2026-03-01, VIP yes, tag Trade show, Newsletter subscribed
 * - bob@beta.com   Bob, plan Basic, 5 seats, renews 2027-01-15, VIP no, Newsletter pending, Product subscribed
 * - cy@alpha.io    no name or fields, tag VIP, Newsletter subscribed then suppressed
 * - dee_x@gamma.org Dee, 100 seats, no audiences, added 2025-01-01
 */
async function seeded(t: Tenant) {
  const api = t.api;
  const plan = await created(api, '/api/custom-fields', {
    label: 'Plan',
    key: 'plan',
    type: 'text',
  });
  const seats = await created(api, '/api/custom-fields', {
    label: 'Seats',
    key: 'seats',
    type: 'number',
  });
  const renewal = await created(api, '/api/custom-fields', {
    label: 'Renewal',
    key: 'renewal',
    type: 'date',
  });
  const vip = await created(api, '/api/custom-fields', {
    label: 'VIP',
    key: 'vip',
    type: 'boolean',
  });
  const tradeShow = await created(api, '/api/tags', { name: 'Trade show' });
  const vipTag = await created(api, '/api/tags', { name: 'VIP' });
  const newsletter = await created(api, '/api/audiences', { name: 'Newsletter' });
  const product = await created(api, '/api/audiences', { name: 'Product' });

  await created(api, '/api/contacts', {
    email: 'ada@alpha.io',
    firstName: 'Ada',
    lastName: 'Lovelace',
    attributes: { [plan]: 'Pro', [seats]: 40, [renewal]: '2026-03-01', [vip]: true },
    tagIds: [tradeShow],
    subscriptions: [{ audienceId: newsletter, status: 'subscribed' }],
    consentAttested: true,
  });
  await created(api, '/api/contacts', {
    email: 'bob@beta.com',
    firstName: 'Bob',
    attributes: { [plan]: 'Basic', [seats]: 5, [renewal]: '2027-01-15', [vip]: false },
    subscriptions: [
      { audienceId: newsletter, status: 'pending' },
      { audienceId: product, status: 'subscribed' },
    ],
    consentAttested: true,
  });
  const cy = await created(api, '/api/contacts', {
    email: 'cy@alpha.io',
    tagIds: [vipTag],
    subscriptions: [{ audienceId: newsletter, status: 'subscribed' }],
    consentAttested: true,
  });
  const suppressed = await api('POST', `/api/contacts/${cy}/suppress`, { reason: null });
  expect(suppressed.statusCode, suppressed.body).toBe(200);
  const dee = await created(api, '/api/contacts', {
    email: 'dee_x@gamma.org',
    firstName: 'Dee',
    attributes: { [seats]: 100 },
  });
  await ctx.owner.query(`update contacts set created_at = '2025-01-01T12:00:00Z' where id = $1`, [
    dee,
  ]);
  return { plan, seats, renewal, vip, tradeShow, vipTag, newsletter, product };
}

const one = (condition: Record<string, unknown>): SegmentDefinitionInput =>
  ({ match: 'all', groups: [{ match: 'all', conditions: [condition] }] }) as SegmentDefinitionInput;

async function preview(api: Api, definition: SegmentDefinitionInput) {
  const res = await api('POST', '/api/segments/preview', { definition });
  expect(res.statusCode, res.body).toBe(200);
  const body = res.json<SegmentPreview>();
  expect(body.sample.length).toBe(Math.min(body.count, 10));
  return body.sample.map((c) => c.email).sort();
}

describe('segment evaluation', () => {
  it('matches every condition type as documented', async () => {
    const t = await tenant();
    const s = await seeded(t);
    const cases: Array<[Record<string, unknown>, string[]]> = [
      [{ kind: 'email', op: 'contains', value: 'ALPHA' }, ['ada@alpha.io', 'cy@alpha.io']],
      [{ kind: 'email', op: 'ends_with', value: '.com' }, ['bob@beta.com']],
      [{ kind: 'email', op: 'starts_with', value: 'bob@' }, ['bob@beta.com']],
      // LIKE wildcards in values are literal.
      [{ kind: 'email', op: 'contains', value: '_' }, ['dee_x@gamma.org']],
      [{ kind: 'email', op: 'contains', value: '%' }, []],
      [{ kind: 'email', op: 'equals', value: 'Cy@Alpha.io' }, ['cy@alpha.io']],
      [{ kind: 'first_name', op: 'is_blank' }, ['cy@alpha.io']],
      [{ kind: 'last_name', op: 'is_blank' }, ['bob@beta.com', 'cy@alpha.io', 'dee_x@gamma.org']],
      [{ kind: 'last_name', op: 'is_not_blank' }, ['ada@alpha.io']],
      // "Not" operators include contacts with no value.
      [
        { kind: 'first_name', op: 'not_equals', value: 'ada' },
        ['bob@beta.com', 'cy@alpha.io', 'dee_x@gamma.org'],
      ],
      [{ kind: 'email_status', op: 'is', value: 'suppressed' }, ['cy@alpha.io']],
      [
        { kind: 'email_status', op: 'is_not', value: 'suppressed' },
        ['ada@alpha.io', 'bob@beta.com', 'dee_x@gamma.org'],
      ],
      [
        { kind: 'audience', op: 'in', audienceId: s.newsletter, state: 'any' },
        ['ada@alpha.io', 'bob@beta.com', 'cy@alpha.io'],
      ],
      // Address problems win over the audience status (cy is suppressed).
      [
        { kind: 'audience', op: 'in', audienceId: s.newsletter, state: 'subscribed' },
        ['ada@alpha.io'],
      ],
      [
        { kind: 'audience', op: 'in', audienceId: s.newsletter, state: 'suppressed' },
        ['cy@alpha.io'],
      ],
      [
        { kind: 'audience', op: 'in', audienceId: s.newsletter, state: 'pending' },
        ['bob@beta.com'],
      ],
      [{ kind: 'audience', op: 'not_in', audienceId: s.newsletter }, ['dee_x@gamma.org']],
      [{ kind: 'tag', op: 'has', tagId: s.tradeShow }, ['ada@alpha.io']],
      [
        { kind: 'tag', op: 'has_not', tagId: s.tradeShow },
        ['bob@beta.com', 'cy@alpha.io', 'dee_x@gamma.org'],
      ],
      [{ kind: 'field', fieldId: s.plan, op: 'equals', value: 'pro' }, ['ada@alpha.io']],
      [
        { kind: 'field', fieldId: s.plan, op: 'not_equals', value: 'pro' },
        ['bob@beta.com', 'cy@alpha.io', 'dee_x@gamma.org'],
      ],
      [{ kind: 'field', fieldId: s.plan, op: 'contains', value: 'as' }, ['bob@beta.com']],
      [
        { kind: 'field', fieldId: s.seats, op: 'gt', value: 10 },
        ['ada@alpha.io', 'dee_x@gamma.org'],
      ],
      [{ kind: 'field', fieldId: s.seats, op: 'lte', value: 40 }, ['ada@alpha.io', 'bob@beta.com']],
      [{ kind: 'field', fieldId: s.seats, op: 'eq', value: 40.0 }, ['ada@alpha.io']],
      [
        { kind: 'field', fieldId: s.seats, op: 'neq', value: 40 },
        ['bob@beta.com', 'cy@alpha.io', 'dee_x@gamma.org'],
      ],
      [{ kind: 'field', fieldId: s.seats, op: 'is_blank' }, ['cy@alpha.io']],
      [{ kind: 'field', fieldId: s.renewal, op: 'before', value: '2026-06-01' }, ['ada@alpha.io']],
      [{ kind: 'field', fieldId: s.renewal, op: 'after', value: '2026-06-01' }, ['bob@beta.com']],
      [{ kind: 'field', fieldId: s.renewal, op: 'on', value: '2027-01-15' }, ['bob@beta.com']],
      [{ kind: 'field', fieldId: s.vip, op: 'is_true' }, ['ada@alpha.io']],
      [{ kind: 'field', fieldId: s.vip, op: 'is_false' }, ['bob@beta.com']],
      [{ kind: 'field', fieldId: s.vip, op: 'is_blank' }, ['cy@alpha.io', 'dee_x@gamma.org']],
      [{ kind: 'created', op: 'before', value: '2026-01-01' }, ['dee_x@gamma.org']],
      [
        { kind: 'created', op: 'after', value: '2025-01-01' },
        ['ada@alpha.io', 'bob@beta.com', 'cy@alpha.io'],
      ],
      [
        { kind: 'created', op: 'after', value: '2024-12-31' },
        ['ada@alpha.io', 'bob@beta.com', 'cy@alpha.io', 'dee_x@gamma.org'],
      ],
      [
        { kind: 'created', op: 'in_last_days', value: 30 },
        ['ada@alpha.io', 'bob@beta.com', 'cy@alpha.io'],
      ],
      [{ kind: 'created', op: 'not_in_last_days', value: 30 }, ['dee_x@gamma.org']],
    ];
    for (const [condition, expected] of cases) {
      expect(await preview(t.api, one(condition)), JSON.stringify(condition)).toEqual(expected);
    }
  });

  it('combines conditions within groups and groups within the segment', async () => {
    const t = await tenant();
    const s = await seeded(t);
    // Any of two groups.
    expect(
      await preview(t.api, {
        match: 'any',
        groups: [
          { match: 'all', conditions: [{ kind: 'tag', op: 'has', tagId: s.tradeShow }] },
          { match: 'all', conditions: [{ kind: 'field', fieldId: s.seats, op: 'gt', value: 50 }] },
        ],
      }),
    ).toEqual(['ada@alpha.io', 'dee_x@gamma.org']);
    // alpha addresses AND (VIP tag OR VIP field yes).
    expect(
      await preview(t.api, {
        match: 'all',
        groups: [
          { match: 'all', conditions: [{ kind: 'email', op: 'contains', value: 'alpha' }] },
          {
            match: 'any',
            conditions: [
              { kind: 'tag', op: 'has', tagId: s.vipTag },
              { kind: 'field', fieldId: s.vip, op: 'is_true' },
            ],
          },
        ],
      }),
    ).toEqual(['ada@alpha.io', 'cy@alpha.io']);
    // All conditions in one group.
    expect(
      await preview(t.api, {
        match: 'all',
        groups: [
          {
            match: 'all',
            conditions: [
              { kind: 'email', op: 'contains', value: 'alpha' },
              { kind: 'email_status', op: 'is', value: 'active' },
            ],
          },
        ],
      }),
    ).toEqual(['ada@alpha.io']);
  });

  it('rejects malformed definitions', async () => {
    const t = await tenant();
    const s = await seeded(t);
    const bad: unknown[] = [
      { match: 'all', groups: [] },
      { match: 'all', groups: [{ match: 'all', conditions: [] }] },
      one({ kind: 'email', op: 'is_blank' }),
      one({ kind: 'email', op: 'contains' }),
      one({ kind: 'created', op: 'in_last_days', value: 0 }),
      one({ kind: 'created', op: 'before', value: '2026-02-30' }),
      one({ kind: 'tag', op: 'has', tagId: 'not-a-uuid' }),
      one({ kind: 'sql', op: 'raw', value: '1=1' }),
      {
        match: 'all',
        groups: Array.from({ length: 3 }, () => ({
          match: 'all',
          conditions: Array.from({ length: 7 }, () => ({
            kind: 'email',
            op: 'contains',
            value: 'a',
          })),
        })),
      },
    ];
    for (const definition of bad) {
      const res = await t.api('POST', '/api/segments/preview', { definition });
      expect(res.statusCode, JSON.stringify(definition)).toBe(400);
      expect(res.json().error.code).toBe('VALIDATION_FAILED');
    }
    // Operators and values must fit the field's type.
    for (const condition of [
      { kind: 'field', fieldId: s.seats, op: 'contains', value: '4' },
      { kind: 'field', fieldId: s.seats, op: 'gt', value: 'ten' },
      { kind: 'field', fieldId: s.renewal, op: 'before', value: 'soon' },
      { kind: 'field', fieldId: s.vip, op: 'equals', value: 'yes' },
    ]) {
      const res = await t.api('POST', '/api/segments/preview', { definition: one(condition) });
      expect(res.statusCode, JSON.stringify(condition)).toBe(400);
      expect(res.json().error.code).toBe('SEGMENT_INVALID');
    }
  });

  it('maps a statement timeout to a clear error', async () => {
    const t = await tenant();
    const err = await withTenant(
      ctx.database.db,
      { organisationId: t.orgId, userId: t.userId },
      async (tx) => {
        await tx.execute(sql`select set_config('statement_timeout', '10', true)`);
        return tx.execute(sql`select pg_sleep(1)`).then(
          () => null,
          (e: unknown) => e,
        );
      },
    ).catch((e: unknown) => e);
    expect(segmentTimeoutError(err)).toMatchObject({ statusCode: 503, code: 'SEGMENT_TOO_SLOW' });
    expect(segmentTimeoutError(new Error('other'))).toBeNull();
  });
});

describe('saved segments', () => {
  const definitionFor = (tagId: string): SegmentDefinitionInput =>
    one({ kind: 'tag', op: 'has', tagId });

  it('creates, lists, reads, counts, updates and deletes, with audit entries', async () => {
    const t = await tenant();
    const s = await seeded(t);
    const id = await created(t.api, '/api/segments', {
      name: 'Trade show leads',
      description: 'Met at the stand',
      definition: definitionFor(s.tradeShow),
    });
    const dup = await t.api('POST', '/api/segments', {
      name: 'TRADE SHOW LEADS',
      definition: definitionFor(s.tradeShow),
    });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error.code).toBe('DUPLICATE_NAME');

    let list = (await t.api('GET', '/api/segments')).json<{ segments: SegmentSummary[] }>()
      .segments;
    expect(list).toMatchObject([
      { id, name: 'Trade show leads', conditionCount: 1, problemCount: 0, lastCount: null },
    ]);

    const count = await t.api('POST', `/api/segments/${id}/count`);
    expect(count.statusCode, count.body).toBe(200);
    expect(count.json().count).toBe(1);
    list = (await t.api('GET', '/api/segments')).json<{ segments: SegmentSummary[] }>().segments;
    expect(list[0]!.lastCount).toBe(1);

    const detail = (await t.api('GET', `/api/segments/${id}`)).json<SegmentDetail>();
    expect(detail).toMatchObject({ description: 'Met at the stand', problems: [] });
    expect(detail.definition.groups[0]!.conditions[0]).toEqual({
      kind: 'tag',
      op: 'has',
      tagId: s.tradeShow,
    });

    const put = await t.api('PUT', `/api/segments/${id}`, {
      name: 'VIPs',
      definition: definitionFor(s.vipTag),
    });
    expect(put.statusCode, put.body).toBe(200);
    const updated = (await t.api('GET', `/api/segments/${id}`)).json<SegmentDetail>();
    // The cached count described the old definition.
    expect(updated).toMatchObject({ name: 'VIPs', description: null, lastCount: null });

    expect((await t.api('DELETE', `/api/segments/${id}`)).statusCode).toBe(204);
    expect((await t.api('GET', `/api/segments/${id}`)).statusCode).toBe(404);
    const { rows } = await ctx.owner.query(
      `select action from audit_logs where organisation_id = $1 and action like 'segment.%' order by created_at`,
      [t.orgId],
    );
    expect(rows.map((r: { action: string }) => r.action)).toEqual([
      'segment.created',
      'segment.updated',
      'segment.deleted',
    ]);
  });

  it('filters the contact list and the export by segment, with the other filters', async () => {
    const t = await tenant();
    const s = await seeded(t);
    const id = await created(t.api, '/api/segments', {
      name: 'Alpha',
      definition: one({ kind: 'email', op: 'contains', value: 'alpha' }),
    });
    const list = await t.api('GET', `/api/contacts?segmentId=${id}`);
    expect(list.statusCode, list.body).toBe(200);
    expect(
      list
        .json<Page<ContactSummary>>()
        .items.map((c) => c.email)
        .sort(),
    ).toEqual(['ada@alpha.io', 'cy@alpha.io']);
    const narrowed = await t.api('GET', `/api/contacts?segmentId=${id}&tagId=${s.vipTag}`);
    expect(narrowed.json<Page<ContactSummary>>().items.map((c) => c.email)).toEqual([
      'cy@alpha.io',
    ]);

    const csv = await t.api('GET', `/api/contacts/export.csv?segmentId=${id}`);
    expect(csv.statusCode).toBe(200);
    const lines = csv.body.trim().split('\r\n');
    expect(lines).toHaveLength(3);
    expect(
      lines
        .slice(1)
        .map((l) => l.split(',')[0])
        .sort(),
    ).toEqual(['ada@alpha.io', 'cy@alpha.io']);
    const { rows } = await ctx.owner.query(
      `select metadata from audit_logs where organisation_id = $1 and action = 'contacts.exported'`,
      [t.orgId],
    );
    expect(rows[0].metadata.segmentId).toBe(id);
  });

  it('refuses to save or use a segment naming something deleted, instead of widening it', async () => {
    const t = await tenant();
    const s = await seeded(t);
    const id = await created(t.api, '/api/segments', {
      name: 'Not at the trade show',
      definition: one({ kind: 'tag', op: 'has_not', tagId: s.tradeShow }),
    });
    expect((await t.api('DELETE', `/api/tags/${s.tradeShow}`)).statusCode).toBe(204);

    const detail = (await t.api('GET', `/api/segments/${id}`)).json<SegmentDetail>();
    expect(detail.problems).toEqual([{ group: 0, condition: 0, message: 'This tag was deleted' }]);
    const list = (await t.api('GET', '/api/segments')).json<{ segments: SegmentSummary[] }>();
    expect(list.segments[0]!.problemCount).toBe(1);

    for (const res of [
      await t.api('POST', `/api/segments/${id}/count`),
      await t.api('GET', `/api/contacts?segmentId=${id}`),
      await t.api('GET', `/api/contacts/export.csv?segmentId=${id}`),
      await t.api('PUT', `/api/segments/${id}`, {
        name: 'Renamed',
        definition: detail.definition,
      }),
      await t.api('POST', '/api/segments', { name: 'Copy', definition: detail.definition }),
    ]) {
      expect(res.statusCode, res.body).toBe(400);
      expect(res.json().error.code).toBe('SEGMENT_INVALID');
    }
    // Deleting a field or audience is caught the same way.
    for (const [url, condition] of [
      [`/api/custom-fields/${s.seats}`, { kind: 'field', fieldId: s.seats, op: 'gt', value: 1 }],
      [`/api/audiences/${s.product}`, { kind: 'audience', op: 'not_in', audienceId: s.product }],
    ] as const) {
      const sid = await created(t.api, '/api/segments', {
        name: `Uses ${url}`,
        definition: one(condition),
      });
      expect((await t.api('DELETE', url)).statusCode).toBe(204);
      expect((await t.api('POST', `/api/segments/${sid}/count`)).json().error.code).toBe(
        'SEGMENT_INVALID',
      );
    }
  });

  it('caps segments per organisation', async () => {
    const t = await tenant();
    const s = await seeded(t);
    await ctx.owner.query(
      `insert into segments (organisation_id, name, definition)
       select $1, 'S' || n, $2::jsonb from generate_series(1, 100) n`,
      [t.orgId, JSON.stringify(definitionFor(s.tradeShow))],
    );
    const res = await t.api('POST', '/api/segments', {
      name: 'One more',
      definition: definitionFor(s.tradeShow),
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('LIMIT_REACHED');
  });
});

describe('segment isolation and permissions', () => {
  it("keeps each organisation's segments and references to itself", async () => {
    const a = await tenant('Alice');
    const s = await seeded(a);
    const id = await created(a.api, '/api/segments', {
      name: 'Alice only',
      definition: one({ kind: 'tag', op: 'has', tagId: s.tradeShow }),
    });
    const b = await tenant('Bob');
    expect((await b.api('GET', `/api/segments/${id}`)).statusCode).toBe(404);
    expect(
      (
        await b.api('PUT', `/api/segments/${id}`, {
          name: 'x',
          definition: one({ kind: 'email', op: 'contains', value: 'a' }),
        })
      ).statusCode,
    ).toBe(404);
    expect((await b.api('DELETE', `/api/segments/${id}`)).statusCode).toBe(404);
    expect((await b.api('POST', `/api/segments/${id}/count`)).statusCode).toBe(404);
    expect((await b.api('GET', '/api/segments')).json().segments).toEqual([]);
    const list = await b.api('GET', `/api/contacts?segmentId=${id}`);
    expect(list.statusCode).toBe(400);
    // Another organisation's tag id is simply unknown here.
    const foreign = await b.api('POST', '/api/segments/preview', {
      definition: one({ kind: 'tag', op: 'has_not', tagId: s.tradeShow }),
    });
    expect(foreign.statusCode).toBe(400);
    expect(foreign.json().error.code).toBe('SEGMENT_INVALID');
    // An email condition in Bob's organisation never sees Alice's contacts.
    const res = await b.api('POST', '/api/segments/preview', {
      definition: one({ kind: 'email', op: 'contains', value: '@' }),
    });
    expect(res.json<SegmentPreview>().count).toBe(0);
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

  it('lets read-only roles view and count segments but not change them', async () => {
    for (const role of ['read_only', 'campaign_manager'] as const) {
      await resetDatabase(ctx.owner);
      const member = await memberWithRole(role);
      const definition = one({ kind: 'email', op: 'contains', value: 'a' });
      const id = await created(member.owner.api, '/api/segments', { name: 'All', definition });
      expect((await member.api('GET', '/api/segments')).statusCode).toBe(200);
      expect((await member.api('GET', `/api/segments/${id}`)).statusCode).toBe(200);
      expect((await member.api('POST', '/api/segments/preview', { definition })).statusCode).toBe(
        200,
      );
      expect((await member.api('POST', `/api/segments/${id}/count`)).statusCode).toBe(200);
      expect(
        (await member.api('POST', '/api/segments', { name: 'Mine', definition })).statusCode,
      ).toBe(403);
      expect(
        (await member.api('PUT', `/api/segments/${id}`, { name: 'X', definition })).statusCode,
      ).toBe(403);
      expect((await member.api('DELETE', `/api/segments/${id}`)).statusCode).toBe(403);
    }
  });
});

describe('review fixes (slice 8)', () => {
  it('rejects year 0000 dates instead of failing in the database', async () => {
    const t = await tenant();
    for (const op of ['before', 'after']) {
      const definition = one({ kind: 'created', op, value: '0000-01-01' });
      expect((await t.api('POST', '/api/segments/preview', { definition })).statusCode).toBe(400);
      expect((await t.api('POST', '/api/segments', { name: op, definition })).statusCode).toBe(400);
    }
  });

  it('folds case the same way for values and stored text', async () => {
    const t = await tenant();
    await created(t.api, '/api/contacts', { email: 'ilker@example.com', firstName: 'İlker' });
    for (const condition of [
      { kind: 'first_name', op: 'equals', value: 'İlker' },
      { kind: 'first_name', op: 'starts_with', value: 'İ' },
      { kind: 'first_name', op: 'contains', value: 'İLKER' },
    ]) {
      expect(await preview(t.api, one(condition)), JSON.stringify(condition)).toEqual([
        'ilker@example.com',
      ]);
    }
    // The contact list search folds the same way.
    const found = await t.api('GET', `/api/contacts?search=${encodeURIComponent('İLKER')}`);
    expect(found.json<Page<ContactSummary>>().items.map((c) => c.email)).toEqual([
      'ilker@example.com',
    ]);
  });

  it('covers the remaining operators', async () => {
    const t = await tenant();
    const s = await seeded(t);
    const bob = (await t.api('GET', '/api/contacts?search=bob')).json<Page<ContactSummary>>()
      .items[0]!;
    await t.api('PUT', `/api/contacts/${bob.id}/subscriptions/${s.product}`, {
      status: 'unsubscribed',
    });
    const cases: Array<[Record<string, unknown>, string[]]> = [
      [{ kind: 'email', op: 'not_contains', value: 'alpha' }, ['bob@beta.com', 'dee_x@gamma.org']],
      [{ kind: 'field', fieldId: s.plan, op: 'is_not_blank' }, ['ada@alpha.io', 'bob@beta.com']],
      [{ kind: 'field', fieldId: s.renewal, op: 'is_blank' }, ['cy@alpha.io', 'dee_x@gamma.org']],
      [
        { kind: 'field', fieldId: s.seats, op: 'is_not_blank' },
        ['ada@alpha.io', 'bob@beta.com', 'dee_x@gamma.org'],
      ],
      [
        { kind: 'audience', op: 'in', audienceId: s.product, state: 'unsubscribed' },
        ['bob@beta.com'],
      ],
    ];
    for (const [condition, expected] of cases) {
      expect(await preview(t.api, one(condition)), JSON.stringify(condition)).toEqual(expected);
    }
  });

  it('rejects a status on "is not in" and fractional days with clear messages', async () => {
    const t = await tenant();
    const s = await seeded(t);
    for (const [condition, message] of [
      [
        { kind: 'audience', op: 'not_in', audienceId: s.newsletter, state: 'subscribed' },
        /A status applies only to/,
      ],
      [{ kind: 'created', op: 'in_last_days', value: 1.5 }, /number of days from 1/],
    ] as const) {
      const res = await t.api('POST', '/api/segments/preview', { definition: one(condition) });
      expect(res.statusCode).toBe(400);
      expect(JSON.stringify(res.json().error)).toMatch(message);
    }
  });

  it('keeps field labels as written in error messages', async () => {
    const t = await tenant();
    const s = await seeded(t);
    const res = await t.api('POST', '/api/segments/preview', {
      definition: one({ kind: 'field', fieldId: s.seats, op: 'gt', value: 'x' }),
    });
    expect(res.json().error.message).toContain('Seats: enter a number');
  });

  it('treats an unreadable stored definition as a problem, not a server error', async () => {
    const t = await tenant();
    const id = await created(t.api, '/api/segments', {
      name: 'Old',
      definition: one({ kind: 'email', op: 'contains', value: 'a' }),
    });
    await ctx.owner.query(
      `update segments set definition = '{"match":"all","groups":[{"match":"all","conditions":[{"kind":"email","op":"sounds_like","value":"a"}]}]}' where id = $1`,
      [id],
    );
    expect((await t.api('GET', '/api/segments')).json().segments[0].problemCount).toBe(1);
    expect((await t.api('GET', `/api/segments/${id}`)).json().problems).toHaveLength(1);
    for (const res of [
      await t.api('POST', `/api/segments/${id}/count`),
      await t.api('GET', `/api/contacts?segmentId=${id}`),
      await t.api('GET', `/api/contacts/export.csv?segmentId=${id}`),
    ]) {
      expect(res.statusCode, res.body).toBe(400);
      expect(res.json().error.code).toBe('SEGMENT_INVALID');
    }
  });

  it('rate-limits segment-filtered contact pages but not plain ones', async () => {
    const t = await tenant();
    const id = await created(t.api, '/api/segments', {
      name: 'All',
      definition: one({ kind: 'email', op: 'contains', value: '@' }),
    });
    const codes: number[] = [];
    for (let i = 0; i < 61; i += 1) {
      codes.push((await t.api('GET', `/api/contacts?segmentId=${id}`)).statusCode);
    }
    expect(codes.slice(0, 60).every((c) => c === 200)).toBe(true);
    expect(codes[60]).toBe(429);
    expect((await t.api('GET', '/api/contacts')).statusCode).toBe(200);
  });

  it('never raises a lower statement timeout', async () => {
    const t = await tenant();
    const scope = { organisationId: t.orgId, userId: t.userId };
    const effective = (initial: string) =>
      withTenant(ctx.database.db, scope, async (tx) => {
        await tx.execute(sql`select set_config('statement_timeout', ${initial}, true)`);
        await setSegmentTimeout(tx);
        const r = await tx.execute<{ t: string }>(
          sql`select current_setting('statement_timeout') as t`,
        );
        return r.rows[0]!.t;
      });
    expect(await effective('2s')).toBe('2s');
    expect(await effective('0')).toBe('10s');
    expect(await effective('1min')).toBe('10s');
  });
});
