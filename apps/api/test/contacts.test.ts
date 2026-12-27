import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import type {
  AudienceSummary,
  ContactDetail,
  ContactSummary,
  OrganisationRole,
  Page,
  TagSummary,
} from '@mailora/shared';
import { withTenant } from '../src/db/tenant.js';
import { audiences, contacts } from '../src/db/schema/index.js';
import {
  MemoryMailer,
  STRONG_PASSWORD,
  ORIGIN,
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
type Api = Awaited<ReturnType<typeof tenant>>['api'];

async function created(api: Api, url: string, body: Record<string, unknown>): Promise<string> {
  const res = await api('POST', url, body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json<{ id: string }>().id;
}
const audience = (api: Api, name = 'Newsletter') => created(api, '/api/audiences', { name });
const tag = (api: Api, name: string) => created(api, '/api/tags', { name });
const contact = (api: Api, body: Record<string, unknown>) => created(api, '/api/contacts', body);
const detail = async (api: Api, id: string) => {
  const res = await api('GET', `/api/contacts/${id}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json<ContactDetail>();
};
const list = async (api: Api, query = '') => {
  const res = await api('GET', `/api/contacts${query}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json<Page<ContactSummary>>();
};

describe('audiences, tags and custom fields', () => {
  it('creates audiences with case-insensitive unique names and reports counts by effective state', async () => {
    const { api } = await tenant();
    const news = await audience(api, 'Newsletter');
    const dup = await api('POST', '/api/audiences', { name: 'NEWSLETTER' });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error.fieldErrors.name).toBeDefined();

    const a = await contact(api, {
      email: 'a@example.com',
      subscriptions: [{ audienceId: news, status: 'subscribed' }],
      consentAttested: true,
    });
    await contact(api, {
      email: 'b@example.com',
      subscriptions: [{ audienceId: news, status: 'pending' }],
    });
    const c = await contact(api, {
      email: 'c@example.com',
      subscriptions: [{ audienceId: news, status: 'subscribed' }],
      consentAttested: true,
    });
    await api('POST', `/api/contacts/${c}/suppress`, {});
    await api('PUT', `/api/contacts/${a}/subscriptions/${news}`, { status: 'unsubscribed' });

    const res = await api('GET', '/api/audiences');
    const [summary] = res.json<{ audiences: AudienceSummary[] }>().audiences;
    expect(summary).toMatchObject({
      name: 'Newsletter',
      doubleOptIn: true,
      counts: { subscribed: 0, pending: 1, unsubscribed: 1, bounced: 0, suppressed: 1 },
    });
  });

  it('deleting an audience keeps its contacts and their history', async () => {
    const { api } = await tenant();
    const news = await audience(api);
    const id = await contact(api, {
      email: 'keep@example.com',
      subscriptions: [{ audienceId: news, status: 'pending' }],
    });
    expect((await api('DELETE', `/api/audiences/${news}`)).statusCode).toBe(204);
    const d = await detail(api, id);
    expect(d.subscriptions).toEqual([]);
    expect(d.events.map((e) => e.kind)).toEqual(['pending', 'created']);
  });

  it('pages through a long history, newest first, and never shows another organisation its own (AUD-055)', async () => {
    const { api, orgId } = await tenant();
    const id = await contact(api, { email: 'long@example.com' });
    // 249 updates after the "created" event: 250 events in all.
    await ctx.owner.query(
      `insert into contact_events (organisation_id, contact_id, kind, source, metadata)
       select $1, $2, 'updated', 'manual', jsonb_build_object('n', g) from generate_series(1, 249) g`,
      [orgId, id],
    );
    const d = await detail(api, id);
    expect(d.events).toHaveLength(100);
    expect(d.eventsNext).toBe(d.events[99]!.id);
    const page = async (before: number) => {
      const res = await api('GET', `/api/contacts/${id}/events?before=${before}`);
      expect(res.statusCode, res.body).toBe(200);
      return res.json<{ events: Array<{ id: number; kind: string }>; next: number | null }>();
    };
    const second = await page(d.eventsNext!);
    expect(second.events).toHaveLength(100);
    expect(second.events[0]!.id).toBeLessThan(d.events[99]!.id);
    const third = await page(second.next!);
    expect(third.events).toHaveLength(50);
    expect(third.next).toBeNull();
    expect(third.events.at(-1)!.kind).toBe('created');
    const ids = [...d.events, ...second.events, ...third.events].map((e) => e.id);
    expect(new Set(ids).size).toBe(250);

    expect((await api('GET', `/api/contacts/${id}/events?before=abc`)).statusCode).toBe(400);
    const other = await tenant('Bob');
    expect((await other.api('GET', `/api/contacts/${id}/events?before=999999`)).statusCode).toBe(
      404,
    );
  });

  it('manages tags with contact counts', async () => {
    const { api } = await tenant();
    const vip = await tag(api, 'VIP');
    expect((await api('POST', '/api/tags', { name: 'vip' })).statusCode).toBe(409);
    await contact(api, { email: 't@example.com', tagIds: [vip] });
    const tags = (await api('GET', '/api/tags')).json<{ tags: TagSummary[] }>().tags;
    expect(tags).toEqual([{ id: vip, name: 'VIP', contactCount: 1 }]);
    expect((await api('PATCH', `/api/tags/${vip}`, { name: 'Very important' })).statusCode).toBe(
      200,
    );
    expect((await api('DELETE', `/api/tags/${vip}`)).statusCode).toBe(204);
  });

  it('validates custom field keys and types, and keeps keys unique', async () => {
    const { api } = await tenant();
    const bad = await api('POST', '/api/custom-fields', {
      label: 'Company',
      key: 'Company Name',
      type: 'text',
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.fieldErrors.key).toBeDefined();
    await created(api, '/api/custom-fields', { label: 'Company', key: 'company', type: 'text' });
    expect(
      (await api('POST', '/api/custom-fields', { label: 'Other', key: 'company', type: 'number' }))
        .statusCode,
    ).toBe(409);
  });
});

describe('contacts', () => {
  it('normalises email and rejects duplicates in the same organisation', async () => {
    const { api } = await tenant();
    const id = await contact(api, {
      email: '  Ada@Example.COM ',
      firstName: 'Ada',
      lastName: 'Lovelace',
    });
    expect((await detail(api, id)).email).toBe('ada@example.com');
    const dup = await api('POST', '/api/contacts', { email: 'ADA@example.com' });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error.code).toBe('CONTACT_EXISTS');
  });

  it('allows the same email in different organisations', async () => {
    const alice = await tenant('Alice');
    const bob = await tenant('Bob');
    await contact(alice.api, { email: 'shared@example.com' });
    await contact(bob.api, { email: 'shared@example.com' });
  });

  it('requires consent attestation to subscribe, and records it in history', async () => {
    const { api } = await tenant();
    const news = await audience(api);
    const noConsent = await api('POST', '/api/contacts', {
      email: 'n@example.com',
      subscriptions: [{ audienceId: news, status: 'subscribed' }],
    });
    expect(noConsent.statusCode).toBe(400);
    expect(noConsent.json().error.fieldErrors.consentAttested).toBeDefined();

    const id = await contact(api, {
      email: 'y@example.com',
      subscriptions: [{ audienceId: news, status: 'subscribed' }],
      consentAttested: true,
    });
    const d = await detail(api, id);
    expect(d.subscriptions[0]).toMatchObject({
      audienceName: 'Newsletter',
      status: 'subscribed',
      state: 'subscribed',
      source: 'manual',
    });
    expect(d.subscriptions[0]!.subscribedAt).not.toBeNull();
    const subscribed = d.events.find((e) => e.kind === 'subscribed')!;
    expect(subscribed).toMatchObject({
      source: 'manual',
      actorName: 'Alice',
      audienceName: 'Newsletter',
    });
    expect(subscribed.metadata).toEqual({
      consent: 'attested_by_team_member',
      audienceName: 'Newsletter',
    });
  });

  it('never re-subscribes someone who unsubscribed; they can only be made pending', async () => {
    const { api } = await tenant();
    const news = await audience(api);
    const id = await contact(api, {
      email: 'u@example.com',
      subscriptions: [{ audienceId: news, status: 'subscribed' }],
      consentAttested: true,
    });
    expect(
      (await api('PUT', `/api/contacts/${id}/subscriptions/${news}`, { status: 'unsubscribed' }))
        .statusCode,
    ).toBe(200);
    const again = await api('PUT', `/api/contacts/${id}/subscriptions/${news}`, {
      status: 'subscribed',
      consentAttested: true,
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe('RESUBSCRIBE_NOT_ALLOWED');
    expect(
      (await api('PUT', `/api/contacts/${id}/subscriptions/${news}`, { status: 'pending' }))
        .statusCode,
    ).toBe(200);
    const d = await detail(api, id);
    expect(d.subscriptions[0]!.status).toBe('pending');
    expect(d.subscriptions[0]!.unsubscribedAt).not.toBeNull();
  });

  it('validates custom field values by type and hides values of deleted fields', async () => {
    const { api } = await tenant();
    const company = await created(api, '/api/custom-fields', {
      label: 'Company',
      key: 'company',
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

    const bad = await api('POST', '/api/contacts', {
      email: 'f@example.com',
      attributes: { [seats]: 'ten', [renewal]: '2026-02-30' },
    });
    expect(bad.statusCode).toBe(400);
    expect(Object.keys(bad.json().error.fieldErrors).sort()).toEqual(
      [`attributes.${renewal}`, `attributes.${seats}`].sort(),
    );

    const id = await contact(api, {
      email: 'f@example.com',
      attributes: { [company]: ' Acme ', [seats]: 10, [renewal]: '2027-01-31' },
    });
    expect((await detail(api, id)).attributes).toEqual({
      [company]: 'Acme',
      [seats]: 10,
      [renewal]: '2027-01-31',
    });

    await api('PATCH', `/api/contacts/${id}`, { attributes: { [seats]: null } });
    expect((await detail(api, id)).attributes).toEqual({
      [company]: 'Acme',
      [renewal]: '2027-01-31',
    });

    await api('DELETE', `/api/custom-fields/${company}`);
    // A new field with the same key does not inherit the old value.
    const company2 = await created(api, '/api/custom-fields', {
      label: 'Company',
      key: 'company',
      type: 'text',
    });
    const after = await detail(api, id);
    expect(after.attributes).toEqual({ [renewal]: '2027-01-31' });
    expect(after.attributes[company2]).toBeUndefined();
  });

  it('records which fields changed, without their values, and refuses duplicate emails on edit', async () => {
    const { api } = await tenant();
    await contact(api, { email: 'taken@example.com' });
    const id = await contact(api, { email: 'e@example.com', firstName: 'Old' });
    expect(
      (await api('PATCH', `/api/contacts/${id}`, { email: 'TAKEN@example.com' })).statusCode,
    ).toBe(409);
    expect(
      (await api('PATCH', `/api/contacts/${id}`, { firstName: 'New', lastName: 'Name' }))
        .statusCode,
    ).toBe(200);
    const updated = (await detail(api, id)).events.find((e) => e.kind === 'updated')!;
    expect(updated.metadata).toEqual({ fields: ['firstName', 'lastName'] });
    expect(JSON.stringify(updated)).not.toContain('New');
  });

  it('replaces tags and records the change', async () => {
    const { api } = await tenant();
    const a = await tag(api, 'Alpha');
    const b = await tag(api, 'Beta');
    const id = await contact(api, { email: 't@example.com', tagIds: [a] });
    expect((await api('PUT', `/api/contacts/${id}/tags`, { tagIds: [b] })).statusCode).toBe(200);
    const d = await detail(api, id);
    expect(d.tags).toEqual([{ id: b, name: 'Beta' }]);
    expect(d.events[0]).toMatchObject({
      kind: 'tags_changed',
      metadata: { added: ['Beta'], removed: ['Alpha'] },
    });
  });

  it('suppression overrides every audience; unsuppress restores it', async () => {
    const { api } = await tenant();
    const news = await audience(api);
    const id = await contact(api, {
      email: 's@example.com',
      subscriptions: [{ audienceId: news, status: 'subscribed' }],
      consentAttested: true,
    });
    await api('POST', `/api/contacts/${id}/suppress`, { reason: 'Asked by phone' });
    let d = await detail(api, id);
    expect(d.emailStatus).toBe('suppressed');
    expect(d.subscriptions[0]!.state).toBe('suppressed');
    expect(d.events[0]).toMatchObject({
      kind: 'suppressed',
      metadata: { reason: 'Asked by phone' },
    });
    await api('POST', `/api/contacts/${id}/unsuppress`, {});
    d = await detail(api, id);
    expect(d.subscriptions[0]!.state).toBe('subscribed');
  });

  it('deletes a contact with its history and writes an audit record without the email', async () => {
    const { api } = await tenant();
    const id = await contact(api, { email: 'gone@example.com' });
    expect((await api('DELETE', `/api/contacts/${id}`)).statusCode).toBe(204);
    expect((await api('GET', `/api/contacts/${id}`)).statusCode).toBe(404);
    const events = await ctx.owner.query('select 1 from contact_events where contact_id = $1', [
      id,
    ]);
    expect(events.rowCount).toBe(0);
    const audit = await ctx.owner.query<{ metadata: unknown }>(
      `select metadata from audit_logs where action = 'contact.deleted'`,
    );
    expect(audit.rowCount).toBe(1);
    expect(JSON.stringify(audit.rows)).not.toContain('gone@example.com');
  });
});

describe('contact list', () => {
  it('searches by the start of the email, its domain, the name or the last name (AUD-338)', async () => {
    const { api } = await tenant();
    await contact(api, { email: 'grace@navy.mil', firstName: 'Grace', lastName: 'Hopper' });
    await contact(api, { email: 'ada@engines.example', firstName: 'Ada', lastName: 'Lovelace' });
    await contact(api, { email: 'pct@example.com', firstName: '100% Real' });
    await contact(api, { email: 'under_score@example.com' });
    const emails = async (q: string) =>
      (await list(api, `?search=${encodeURIComponent(q)}`)).items.map((c) => c.email).sort();
    expect(await emails('GRACE@')).toEqual(['grace@navy.mil']); // the address
    expect(await emails('navy')).toEqual(['grace@navy.mil']); // the domain
    expect(await emails('@NAVY.m')).toEqual(['grace@navy.mil']); // typed with its @
    expect(await emails('  ada   love ')).toEqual(['ada@engines.example']); // "first last"
    expect(await emails('hop')).toEqual(['grace@navy.mil']); // the last name
    expect(await emails('example')).toEqual(['pct@example.com', 'under_score@example.com']);
    // Literal text, no wildcards.
    expect(await emails('100%')).toEqual(['pct@example.com']);
    expect(await emails('under_')).toEqual(['under_score@example.com']);
    expect(await emails('%')).toEqual([]);
    expect(await emails('_')).toEqual([]);
    // Not the middle of a word.
    expect(await emails('race')).toEqual([]);
    expect(await emails('elace')).toEqual([]);
  });

  it('filters by tag, audience and subscriber state', async () => {
    const { api } = await tenant();
    const news = await audience(api, 'News');
    const vip = await tag(api, 'VIP');
    const sub = await contact(api, {
      email: 'sub@example.com',
      tagIds: [vip],
      subscriptions: [{ audienceId: news, status: 'subscribed' }],
      consentAttested: true,
    });
    const pend = await contact(api, {
      email: 'pend@example.com',
      subscriptions: [{ audienceId: news, status: 'pending' }],
    });
    const supp = await contact(api, {
      email: 'supp@example.com',
      subscriptions: [{ audienceId: news, status: 'subscribed' }],
      consentAttested: true,
    });
    await api('POST', `/api/contacts/${supp}/suppress`, {});
    await contact(api, { email: 'none@example.com' });

    const ids = async (q: string) => (await list(api, q)).items.map((c) => c.id).sort();
    expect(await ids(`?tagId=${vip}`)).toEqual([sub]);
    expect(await ids(`?audienceId=${news}`)).toEqual([sub, pend, supp].sort());
    expect(await ids(`?audienceId=${news}&state=subscribed`)).toEqual([sub]);
    expect(await ids(`?state=pending`)).toEqual([pend]);
    expect(await ids(`?state=suppressed`)).toEqual([supp]);
    const states = (await list(api, `?audienceId=${news}`)).items.map((c) => [
      c.email,
      c.audienceState,
    ]);
    expect(Object.fromEntries(states)).toEqual({
      'sub@example.com': 'subscribed',
      'pend@example.com': 'pending',
      'supp@example.com': 'suppressed',
    });
  });

  it('pages with keyset cursors without skipping or repeating rows that share a timestamp', async () => {
    const { api, orgId } = await tenant();
    // Seven contacts with the same created_at (one statement) to stress tie-breaking.
    await ctx.owner.query(
      `insert into contacts (organisation_id, email)
       select $1, 'p' || g || '@example.com' from generate_series(1, 7) g`,
      [orgId],
    );
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: Page<ContactSummary> = await list(
        api,
        `?limit=3${cursor ? `&cursor=${cursor}` : ''}`,
      );
      seen.push(...page.items.map((c) => c.email));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(seen).toHaveLength(7);
    expect(new Set(seen).size).toBe(7);
  });

  it('rejects a tampered cursor', async () => {
    const { api } = await tenant();
    const res = await api('GET', '/api/contacts?cursor=bm90LWpzb24');
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('INVALID_CURSOR');
  });
});

describe('bulk actions', () => {
  it('tags, subscribes (skipping unsubscribed), unsubscribes, suppresses and deletes', async () => {
    const { api } = await tenant();
    const news = await audience(api);
    const vip = await tag(api, 'VIP');
    const ids = [
      await contact(api, { email: '1@example.com' }),
      await contact(api, {
        email: '2@example.com',
        subscriptions: [{ audienceId: news, status: 'pending' }],
      }),
      await contact(api, {
        email: '3@example.com',
        subscriptions: [{ audienceId: news, status: 'subscribed' }],
        consentAttested: true,
      }),
    ];
    await api('PUT', `/api/contacts/${ids[2]}/subscriptions/${news}`, { status: 'unsubscribed' });

    const bulk = (body: Record<string, unknown>) =>
      api('POST', '/api/contacts/bulk', { contactIds: ids, ...body });
    expect((await bulk({ action: 'add_tag', tagId: vip })).json()).toEqual({
      affected: 3,
      skipped: 0,
    });
    expect((await bulk({ action: 'add_tag', tagId: vip })).json()).toEqual({
      affected: 0,
      skipped: 3,
    });

    expect((await bulk({ action: 'subscribe', audienceId: news })).statusCode).toBe(400);
    expect(
      (await bulk({ action: 'subscribe', audienceId: news, consentAttested: true })).json(),
    ).toEqual({ affected: 2, skipped: 1 });
    const third = await detail(api, ids[2]!);
    expect(third.subscriptions[0]!.status).toBe('unsubscribed');

    expect((await bulk({ action: 'unsubscribe', audienceId: news })).json()).toEqual({
      affected: 2,
      skipped: 1,
    });
    expect((await bulk({ action: 'suppress' })).json()).toEqual({ affected: 3, skipped: 0 });
    expect((await bulk({ action: 'remove_tag', tagId: vip })).json()).toEqual({
      affected: 3,
      skipped: 0,
    });
    expect((await bulk({ action: 'delete' })).json()).toEqual({ affected: 3, skipped: 0 });
    expect((await list(api)).items).toHaveLength(0);
  });

  it('caps the selection size', async () => {
    const { api } = await tenant();
    const ids = Array.from({ length: 501 }, () => crypto.randomUUID());
    expect(
      (await api('POST', '/api/contacts/bulk', { action: 'suppress', contactIds: ids })).statusCode,
    ).toBe(400);
  });
});

describe('contact tenant isolation', () => {
  it('cannot read, change or bulk-modify another organisation’s contacts', async () => {
    const alice = await tenant('Alice');
    const bob = await tenant('Bob');
    const id = await contact(alice.api, { email: 'secret@example.com' });

    expect((await bob.api('GET', `/api/contacts/${id}`)).statusCode).toBe(404);
    expect((await bob.api('PATCH', `/api/contacts/${id}`, { firstName: 'X' })).statusCode).toBe(
      404,
    );
    expect((await bob.api('DELETE', `/api/contacts/${id}`)).statusCode).toBe(404);
    expect((await bob.api('POST', `/api/contacts/${id}/suppress`, {})).statusCode).toBe(404);
    expect((await list(bob.api, '?search=secret')).items).toHaveLength(0);
    const bulk = await bob.api('POST', '/api/contacts/bulk', {
      action: 'delete',
      contactIds: [id],
    });
    expect(bulk.json()).toEqual({ affected: 0, skipped: 1 });
    expect((await detail(alice.api, id)).email).toBe('secret@example.com');
  });

  it('cannot use another organisation’s audience or tag', async () => {
    const alice = await tenant('Alice');
    const bob = await tenant('Bob');
    const aliceAudience = await audience(alice.api);
    const aliceTag = await tag(alice.api, 'A');
    const res = await bob.api('POST', '/api/contacts', {
      email: 'x@example.com',
      subscriptions: [{ audienceId: aliceAudience, status: 'pending' }],
    });
    expect(res.statusCode).toBe(400);
    expect(
      (await bob.api('POST', '/api/contacts', { email: 'y@example.com', tagIds: [aliceTag] }))
        .statusCode,
    ).toBe(400);
    expect((await bob.api('GET', `/api/contacts?audienceId=${aliceAudience}`)).statusCode).toBe(
      400,
    );
  });

  it('is enforced by RLS and by composite foreign keys in the database', async () => {
    const alice = await tenant('Alice');
    const bob = await tenant('Bob');
    const aliceAudience = await audience(alice.api);
    const bobContact = await contact(bob.api, { email: 'b@example.com' });

    const seen = await withTenant(
      ctx.database.db,
      { organisationId: bob.orgId, userId: bob.userId },
      (tx) => tx.select({ id: audiences.id }).from(audiences),
    );
    expect(seen).toHaveLength(0);
    const noContext = await ctx.database.db.select({ id: contacts.id }).from(contacts);
    expect(noContext).toHaveLength(0);

    // Even the RLS-bypassing owner cannot link Bob's contact to Alice's audience.
    await expect(
      ctx.owner.query(
        `insert into audience_memberships (organisation_id, audience_id, contact_id, status, source)
         values ($1, $2, $3, 'subscribed', 'manual')`,
        [bob.orgId, aliceAudience, bobContact],
      ),
    ).rejects.toThrow(/foreign key/);
  });

  it('keeps contact history append-only for the application role', async () => {
    const { api, orgId } = await tenant();
    await contact(api, { email: 'h@example.com' });
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('app.org_id', $1, true)`, [orgId]);
      expect((await client.query('select 1 from contact_events')).rowCount).toBe(1);
      expect((await client.query(`update contact_events set source = 'api'`)).rowCount).toBe(0);
      expect((await client.query('delete from contact_events')).rowCount).toBe(0);
      await client.query('rollback');
    } finally {
      await client.end();
    }
  });
});

describe('contact permissions', () => {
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

  it('lets read-only roles list but not change contacts', async () => {
    const { owner, api } = await memberWithRole('analyst');
    const id = await contact(owner.api, { email: 'r@example.com' });
    expect((await api('GET', '/api/contacts')).statusCode).toBe(200);
    expect((await api('GET', `/api/contacts/${id}`)).statusCode).toBe(200);
    expect((await api('POST', '/api/contacts', { email: 'n@example.com' })).statusCode).toBe(403);
    expect((await api('PATCH', `/api/contacts/${id}`, { firstName: 'X' })).statusCode).toBe(403);
    expect((await api('POST', '/api/audiences', { name: 'X' })).statusCode).toBe(403);
    expect(
      (await api('POST', '/api/contacts/bulk', { action: 'delete', contactIds: [id] })).statusCode,
    ).toBe(403);
  });

  it('lets marketing managers change contacts', async () => {
    const { api } = await memberWithRole('marketing_manager');
    await contact(api, { email: 'm@example.com' });
  });
});

describe('members list pagination (AUD-011)', () => {
  it('pages through members by name', async () => {
    const owner = await tenant('Olive');
    for (const name of ['Bea', 'Cal']) {
      const r = await register(ctx.app, { name });
      await ctx.owner.query(
        `insert into memberships (organisation_id, user_id, role) values ($1, $2, 'read_only')`,
        [owner.orgId, r.me.user.id],
      );
    }
    const first = (await owner.api('GET', '/api/organisation/members?limit=2')).json();
    expect(first.members.map((m: { name: string }) => m.name)).toEqual(['Bea', 'Cal']);
    const second = (
      await owner.api('GET', `/api/organisation/members?limit=2&cursor=${first.nextCursor}`)
    ).json();
    expect(second.members.map((m: { name: string }) => m.name)).toEqual(['Olive']);
    expect(second.nextCursor).toBeNull();
  });
});

describe('review fixes', () => {
  async function unsubscribedContact(api: Api) {
    const news = await audience(api);
    const id = await contact(api, {
      email: 'gone@example.com',
      subscriptions: [{ audienceId: news, status: 'subscribed' }],
      consentAttested: true,
    });
    expect(
      (await api('PUT', `/api/contacts/${id}/subscriptions/${news}`, { status: 'unsubscribed' }))
        .statusCode,
    ).toBe(200);
    return { news, id };
  }

  it('AUD-045: cannot re-subscribe via pending, by hand or in bulk', async () => {
    const { api } = await tenant();
    const { news, id } = await unsubscribedContact(api);
    expect(
      (await api('PUT', `/api/contacts/${id}/subscriptions/${news}`, { status: 'pending' }))
        .statusCode,
    ).toBe(200);
    const again = await api('PUT', `/api/contacts/${id}/subscriptions/${news}`, {
      status: 'subscribed',
      consentAttested: true,
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe('RESUBSCRIBE_NOT_ALLOWED');
    const bulk = await api('POST', '/api/contacts/bulk', {
      action: 'subscribe',
      audienceId: news,
      consentAttested: true,
      contactIds: [id],
    });
    expect(bulk.json()).toEqual({ affected: 0, skipped: 1 });
    expect((await detail(api, id)).subscriptions[0]!.status).toBe('pending');
  });

  it('AUD-045: keeps the unsubscribe record when removing from the audience', async () => {
    const { api } = await tenant();
    const { news, id } = await unsubscribedContact(api);
    const remove = await api('DELETE', `/api/contacts/${id}/subscriptions/${news}`);
    expect(remove.statusCode).toBe(409);
    expect(remove.json().error.code).toBe('UNSUBSCRIBE_RECORD_KEPT');
    const bulk = await api('POST', '/api/contacts/bulk', {
      action: 'remove_from_audience',
      audienceId: news,
      contactIds: [id],
    });
    expect(bulk.json()).toEqual({ affected: 0, skipped: 1 });
    expect(
      (
        await api('PUT', `/api/contacts/${id}/subscriptions/${news}`, {
          status: 'subscribed',
          consentAttested: true,
        })
      ).statusCode,
    ).toBe(409);
    expect((await detail(api, id)).subscriptions[0]!.status).toBe('unsubscribed');
  });

  it('AUD-046: a deleted unsubscriber comes back suppressed, and only a hash is kept', async () => {
    const { api } = await tenant();
    const { id } = await unsubscribedContact(api);
    await contact(api, { email: 'fine@example.com' });
    const fine = (await list(api, '?search=fine')).items[0]!.id;
    expect((await api('DELETE', `/api/contacts/${id}`)).statusCode).toBe(204);
    expect((await api('DELETE', `/api/contacts/${fine}`)).statusCode).toBe(204);

    const stored = await ctx.owner.query<{ email_hash: string; reason: string }>(
      'select email_hash, reason from suppressed_addresses',
    );
    expect(stored.rows).toHaveLength(1);
    expect(stored.rows[0]!.reason).toBe('unsubscribed');
    expect(JSON.stringify(stored.rows)).not.toContain('gone@example.com');

    const back = await contact(api, { email: 'GONE@example.com' });
    const d = await detail(api, back);
    expect(d.emailStatus).toBe('suppressed');
    expect(d.events[0]).toMatchObject({ kind: 'suppressed', source: 'system' });
    const lift = await api('POST', `/api/contacts/${back}/unsuppress`, {});
    expect(lift.statusCode).toBe(409);
    expect(lift.json().error.code).toBe('ADDRESS_ON_SUPPRESSION_LIST');

    // Never-unsubscribed contacts leave nothing behind.
    expect((await detail(api, await contact(api, { email: 'fine@example.com' }))).emailStatus).toBe(
      'active',
    );
  });

  it('AUD-046: bulk delete and email changes respect the suppression list', async () => {
    const { api } = await tenant();
    const a = await contact(api, { email: 'a@example.com' });
    await api('POST', `/api/contacts/${a}/suppress`, {});
    expect(
      (await api('POST', '/api/contacts/bulk', { action: 'delete', contactIds: [a] })).json(),
    ).toEqual({ affected: 1, skipped: 0 });
    const b = await contact(api, { email: 'b@example.com' });
    expect((await api('PATCH', `/api/contacts/${b}`, { email: 'a@example.com' })).statusCode).toBe(
      200,
    );
    expect((await detail(api, b)).emailStatus).toBe('suppressed');
  });

  it('AUD-046: suppression lists are per organisation', async () => {
    const alice = await tenant('Alice');
    const bob = await tenant('Bob');
    const id = await contact(alice.api, { email: 'x@example.com' });
    await alice.api('POST', `/api/contacts/${id}/suppress`, {});
    await alice.api('DELETE', `/api/contacts/${id}`);
    expect(
      (await detail(bob.api, await contact(bob.api, { email: 'x@example.com' }))).emailStatus,
    ).toBe('active');
  });

  it('AUD-048/049: tampered cursors and control characters are 400s', async () => {
    const { api } = await tenant();
    const uuid = crypto.randomUUID();
    const cursor = (key: string) => Buffer.from(JSON.stringify([key, uuid])).toString('base64url');
    for (const key of ['garbage', '2026-02-31 10:00:00+00', 'a\u0000b']) {
      const res = await api('GET', `/api/contacts?cursor=${cursor(key)}`);
      expect(res.statusCode, key).toBe(400);
      expect(res.json().error.code).toBe('INVALID_CURSOR');
    }
    expect((await api('GET', '/api/contacts?search=a%00b')).statusCode).toBe(400);
  });

  it('AUD-052: parallel creates cannot exceed the audience limit', async () => {
    const { api, orgId } = await tenant();
    await ctx.owner.query(
      `insert into audiences (organisation_id, name) select $1, 'A' || g from generate_series(1, 98) g`,
      [orgId],
    );
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        api('POST', '/api/audiences', { name: `Parallel ${i}` }),
      ),
    );
    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(2);
    expect(results.filter((r) => r.statusCode === 409)).toHaveLength(18);
  });

  it('AUD-053: history keeps the name of a deleted audience', async () => {
    const { api } = await tenant();
    const news = await audience(api, 'Spring sale');
    const id = await contact(api, {
      email: 'h@example.com',
      subscriptions: [{ audienceId: news, status: 'pending' }],
    });
    await api('DELETE', `/api/audiences/${news}`);
    expect((await detail(api, id)).events[0]).toMatchObject({
      kind: 'pending',
      audienceName: 'Spring sale',
    });
  });
});
