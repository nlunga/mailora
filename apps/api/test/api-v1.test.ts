/** Public API v1 and API keys (slice 18, ADR-0015). */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type {
  ApiContact,
  ApiKeyCreated,
  ApiKeySummary,
  ApiRequestLogEntry,
  Page,
} from '@mailora/shared';
import { createTestContext, resetDatabase, type TestContext } from './helpers.js';
import { registeredV1Routes } from '../src/modules/api-v1/routes.js';
import { memberWithRole, tenant, type Tenant } from './tenant-helpers.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx.close());
beforeEach(async () => resetDatabase(ctx.owner));

let ipCounter = 0;
const nextIp = () => {
  ipCounter += 1;
  return `192.0.2.${(ipCounter % 250) + 1}`;
};

async function createKey(t: Tenant, scopes: string[], extra: Record<string, unknown> = {}) {
  const res = await t.api('POST', '/api/integrations/api-keys', { name: 'Shop', scopes, ...extra });
  expect(res.statusCode, res.body).toBe(201);
  return res.json<ApiKeyCreated>();
}

function v1(key: string | null, method: string, url: string, payload?: unknown, ip = nextIp()) {
  return ctx.app.inject({
    method: method as 'GET',
    url: `/api/v1${url}`,
    remoteAddress: ip,
    headers: key ? { authorization: `Bearer ${key}` } : {},
    ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}),
  });
}

async function created(t: Tenant, url: string, body: Record<string, unknown>) {
  const res = await t.api('POST', url, body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json<{ id: string }>().id;
}

describe('API keys', () => {
  it('shows a key once, stores only its hash, lists, revokes and audits', async () => {
    const t = await tenant(ctx);
    const k = await createKey(t, ['contacts:read', 'contacts:write']);
    expect(k.key).toMatch(/^mlr_[A-Za-z0-9]{8}_[A-Za-z0-9]{32}$/);
    expect(k.key.slice(4, 12)).toBe(k.prefix);
    const stored = await ctx.owner.query('select key_hash from api_keys');
    expect(stored.rows[0].key_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(stored.rows)).not.toContain(k.key);

    const list = (await t.api('GET', '/api/integrations/api-keys')).json<ApiKeySummary[]>();
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(k.key);

    expect((await v1(k.key, 'GET', '/contacts')).statusCode).toBe(200);
    const revoke = await t.api('POST', `/api/integrations/api-keys/${k.id}/revoke`);
    expect(revoke.json<ApiKeySummary>().revokedAt).toBeTruthy();
    const after = await v1(k.key, 'GET', '/contacts');
    expect(after.statusCode).toBe(401);
    expect(after.json().error.code).toBe('API_KEY_INVALID');

    const audit = await ctx.owner.query(
      `select action, metadata from audit_logs where target_type = 'api_key' order by created_at`,
    );
    expect(audit.rows.map((r) => r.action)).toEqual(['api_key.created', 'api_key.revoked']);
    expect(JSON.stringify(audit.rows)).not.toContain(k.key);
  });

  it('only admins manage keys; analysts can look', async () => {
    const { owner, api: analyst } = await memberWithRole(ctx, 'analyst');
    expect((await analyst('GET', '/api/integrations/api-keys')).statusCode).toBe(200);
    expect(
      (
        await analyst('POST', '/api/integrations/api-keys', {
          name: 'x',
          scopes: ['contacts:read'],
        })
      ).statusCode,
    ).toBe(403);
    const { api: manager } = await memberWithRole(ctx, 'marketing_manager');
    expect(
      (
        await manager('POST', '/api/integrations/api-keys', {
          name: 'x',
          scopes: ['contacts:read'],
        })
      ).statusCode,
    ).toBe(403);
    expect(owner).toBeTruthy();
  });

  it('refuses expired keys, keys of suspended organisations, and session cookies', async () => {
    const t = await tenant(ctx);
    const k = await createKey(t, ['contacts:read'], { expiresInDays: 1 });
    await ctx.owner.query(`update api_keys set expires_at = now() - interval '1 second'`);
    expect((await v1(k.key, 'GET', '/contacts')).statusCode).toBe(401);

    const k2 = await createKey(t, ['contacts:read']);
    await ctx.owner.query(`update organisations set status = 'suspended'`);
    expect((await v1(k2.key, 'GET', '/contacts')).statusCode).toBe(401);
    await ctx.owner.query(`update organisations set status = 'active'`);

    // A logged-in browser gets nothing from v1 without a key.
    expect((await t.api('GET', '/api/v1/contacts')).statusCode).toBe(401);
  });

  it('enforces scopes', async () => {
    const t = await tenant(ctx);
    const read = await createKey(t, ['contacts:read']);
    const res = await v1(read.key, 'POST', '/contacts', { email: 'a@example.org' });
    expect(res.statusCode).toBe(403);
    expect((await v1(read.key, 'GET', '/campaigns')).statusCode).toBe(403);
    expect(
      (
        await v1(read.key, 'POST', '/events', {
          type: 'order_placed',
          email: 'a@example.org',
          externalId: '1',
          currency: 'ZAR',
          total: 100,
        })
      ).statusCode,
    ).toBe(403);
  });
});

const UUID = '00000000-0000-4000-8000-000000000001';
const ORDER = {
  type: 'order_placed',
  email: 's@example.org',
  externalId: 'S1',
  currency: 'ZAR',
  total: 1,
};
/** Every v1 route with the scope it needs and a valid request (AUD review: scopes on 3 routes only). */
const SCOPED: Array<[string, string, string, unknown?]> = [
  ['contacts:read', 'GET', '/contacts'],
  ['contacts:read', 'GET', `/contacts/${UUID}`],
  ['contacts:read', 'GET', '/audiences'],
  ['contacts:read', 'GET', '/tags'],
  ['contacts:read', 'GET', '/custom-fields'],
  ['contacts:write', 'POST', '/contacts', { email: 's@example.org' }],
  ['contacts:write', 'PATCH', `/contacts/${UUID}`, { firstName: 'S' }],
  ['contacts:write', 'DELETE', `/contacts/${UUID}`],
  ['contacts:write', 'PUT', `/contacts/${UUID}/subscriptions/${UUID}`, { status: 'unsubscribed' }],
  ['contacts:write', 'DELETE', `/contacts/${UUID}/subscriptions/${UUID}`],
  ['contacts:write', 'POST', `/contacts/${UUID}/tags`, { add: [UUID] }],
  ['campaigns:read', 'GET', '/campaigns'],
  ['campaigns:read', 'GET', `/campaigns/${UUID}`],
  ['events:write', 'POST', '/events', ORDER],
  ['transactional:send', 'POST', `/transactional/${UUID}/send`, { to: 's@example.org' }],
  ['transactional:send', 'GET', '/transactional/messages/1'],
];
const ALL_SCOPES = [
  'contacts:read',
  'contacts:write',
  'campaigns:read',
  'events:write',
  'transactional:send',
];

describe('scopes', () => {
  it('refuses every route to a key without its scope, and lets one with it through', async () => {
    const t = await tenant(ctx);
    const keys = new Map<string, string>();
    for (const scope of ALL_SCOPES) {
      keys.set(`only:${scope}`, (await createKey(t, [scope])).key);
      keys.set(
        `not:${scope}`,
        (
          await createKey(
            t,
            ALL_SCOPES.filter((x) => x !== scope),
          )
        ).key,
      );
    }
    const covered = new Set<string>();
    for (const [scope, method, url, body] of SCOPED) {
      covered.add(`${method} /api/v1${url.replaceAll(UUID, ':id').replace(/\/1$/, '/:id')}`);
      const refused = await v1(keys.get(`not:${scope}`)!, method, url, body);
      expect(refused.statusCode, `${method} ${url} without ${scope}`).toBe(403);
      const allowed = await v1(keys.get(`only:${scope}`)!, method, url, body);
      expect(allowed.statusCode, `${method} ${url} with ${scope}: ${allowed.body}`).not.toBe(403);
      expect(allowed.statusCode).toBeLessThan(500);
    }
    // A new route must join the table.
    const normalised = [...registeredV1Routes]
      .filter((r) => !r.endsWith('/openapi.json'))
      .map((r) => r.replace(/:\w+/g, ':id'));
    for (const r of normalised) expect(covered.has(r), `${r} has no scope test`).toBe(true);
  });
});

describe('contacts through API v1', () => {
  it('creates, reads, updates, tags, subscribes and deletes with the app’s rules', async () => {
    const t = await tenant(ctx);
    const audienceId = await created(t, '/api/audiences', { name: 'News', doubleOptIn: false });
    const tagId = await created(t, '/api/tags', { name: 'Customer' });
    await created(t, '/api/custom-fields', { label: 'Company', key: 'company', type: 'text' });
    const k = await createKey(t, ['contacts:read', 'contacts:write']);

    // Subscribing needs consent.
    const noConsent = await v1(k.key, 'POST', '/contacts', {
      email: 'ann@example.org',
      subscriptions: [{ audienceId, status: 'subscribed' }],
    });
    expect(noConsent.statusCode).toBe(400);

    const create = await v1(k.key, 'POST', '/contacts', {
      email: 'Ann@Example.org',
      firstName: 'Ann',
      fields: { company: 'Acme' },
      tagIds: [tagId],
      subscriptions: [{ audienceId, status: 'subscribed' }],
      consentAttested: true,
    });
    expect(create.statusCode, create.body).toBe(201);
    const ann = create.json<ApiContact>();
    expect(ann).toMatchObject({
      email: 'ann@example.org',
      firstName: 'Ann',
      fields: { company: 'Acme' },
      tags: ['Customer'],
      subscriptions: [{ audienceId, status: 'subscribed' }],
    });

    const unknownField = await v1(k.key, 'PATCH', `/contacts/${ann.id}`, { fields: { nope: 1 } });
    expect(unknownField.statusCode).toBe(400);
    expect(unknownField.json().error.fieldErrors['fields.nope']).toBeDefined();

    const dup = await v1(k.key, 'POST', '/contacts', { email: 'ann@example.org' });
    expect(dup.statusCode).toBe(409);
    const upsert = await v1(k.key, 'POST', '/contacts', {
      email: 'ann@example.org',
      lastName: 'Lee',
      upsert: true,
    });
    expect(upsert.statusCode).toBe(200);
    expect(upsert.json<ApiContact>()).toMatchObject({
      id: ann.id,
      firstName: 'Ann',
      lastName: 'Lee',
    });

    const untag = await v1(k.key, 'POST', `/contacts/${ann.id}/tags`, { remove: [tagId] });
    expect(untag.json<ApiContact>().tags).toEqual([]);

    // Subscribing needs the client to attest consent, here as on create.
    const subNoConsent = await v1(k.key, 'PUT', `/contacts/${ann.id}/subscriptions/${audienceId}`, {
      status: 'subscribed',
    });
    expect(subNoConsent.statusCode).toBe(400);
    expect(subNoConsent.json().error.fieldErrors.consentAttested).toBeDefined();

    // Unsubscribed through the API, and never subscribed again through it (AUD-045).
    await v1(k.key, 'PUT', `/contacts/${ann.id}/subscriptions/${audienceId}`, {
      status: 'unsubscribed',
    });
    const again = await v1(k.key, 'PUT', `/contacts/${ann.id}/subscriptions/${audienceId}`, {
      status: 'subscribed',
      consentAttested: true,
    });
    expect(again.statusCode).toBe(409);
    const upsertAgain = await v1(k.key, 'POST', '/contacts', {
      email: 'ann@example.org',
      subscriptions: [{ audienceId, status: 'subscribed' }],
      consentAttested: true,
      upsert: true,
    });
    expect(upsertAgain.statusCode).toBe(409);

    // History says it came from the API, with no person.
    const events = await ctx.owner.query(
      `select kind, source, actor_user_id from contact_events order by id`,
    );
    expect(events.rows.every((r) => r.source === 'api' && r.actor_user_id === null)).toBe(true);

    const list = (await v1(k.key, 'GET', '/contacts?email=ann@example.org')).json<
      Page<ApiContact>
    >();
    expect(list.items.map((c) => c.id)).toEqual([ann.id]);

    expect((await v1(k.key, 'DELETE', `/contacts/${ann.id}`)).statusCode).toBe(204);
    // Re-created, the address comes back suppressed (AUD-046).
    const back = await v1(k.key, 'POST', '/contacts', { email: 'ann@example.org' });
    expect(back.json<ApiContact>().emailStatus).toBe('suppressed');
  });

  it('pages contacts and syncs by updatedSince', async () => {
    const t = await tenant(ctx);
    const k = await createKey(t, ['contacts:read', 'contacts:write']);
    for (let i = 0; i < 5; i += 1) {
      expect(
        (await v1(k.key, 'POST', '/contacts', { email: `p${i}@example.org` })).statusCode,
      ).toBe(201);
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const url: string = `/contacts?limit=2${cursor ? `&cursor=${cursor}` : ''}`;
      const res = (await v1(k.key, 'GET', url)).json<Page<ApiContact>>();
      seen.push(...res.items.map((c) => c.email));
      cursor = res.nextCursor;
    } while (cursor);
    expect(seen).toEqual(['p4', 'p3', 'p2', 'p1', 'p0'].map((p) => `${p}@example.org`));

    const since = new Date(Date.now() - 60_000).toISOString();
    const sync = (
      await v1(k.key, 'GET', `/contacts?updatedSince=${encodeURIComponent(since)}&limit=10`)
    ).json<Page<ApiContact>>();
    expect(sync.items.map((c) => c.email)).toEqual(
      ['p0', 'p1', 'p2', 'p3', 'p4'].map((p) => `${p}@example.org`),
    );
    expect((await v1(k.key, 'GET', '/contacts?cursor=garbage')).statusCode).toBe(400);
  });

  it('keeps an old address suppressed when a contact changes email (AUD-238)', async () => {
    const t = await tenant(ctx);
    const audienceId = await created(t, '/api/audiences', { name: 'News', doubleOptIn: false });
    const k = await createKey(t, ['contacts:read', 'contacts:write']);
    const x = (
      await v1(k.key, 'POST', '/contacts', {
        email: 'x@example.org',
        subscriptions: [{ audienceId, status: 'subscribed' }],
        consentAttested: true,
      })
    ).json<ApiContact>();
    await v1(k.key, 'PUT', `/contacts/${x.id}/subscriptions/${audienceId}`, {
      status: 'unsubscribed',
    });
    expect(
      (await v1(k.key, 'PATCH', `/contacts/${x.id}`, { email: 'y@example.org' })).statusCode,
    ).toBe(200);
    const again = await v1(k.key, 'POST', '/contacts', {
      email: 'x@example.org',
      subscriptions: [{ audienceId, status: 'subscribed' }],
      consentAttested: true,
    });
    expect(again.statusCode, again.body).toBe(201);
    expect(again.json<ApiContact>().emailStatus).toBe('suppressed');
  });

  it('counts subscription and tag changes for updatedSince (AUD-239)', async () => {
    const t = await tenant(ctx);
    const audienceId = await created(t, '/api/audiences', { name: 'News', doubleOptIn: false });
    const tagId = await created(t, '/api/tags', { name: 'VIP' });
    const k = await createKey(t, ['contacts:read', 'contacts:write']);
    const a = (await v1(k.key, 'POST', '/contacts', { email: 'a@example.org' })).json<ApiContact>();
    const b = (await v1(k.key, 'POST', '/contacts', { email: 'b@example.org' })).json<ApiContact>();
    await ctx.owner.query(`update contacts set updated_at = now() - interval '1 hour'`);
    const since = new Date(Date.now() - 60_000).toISOString();
    const changed = async () =>
      (await v1(k.key, 'GET', `/contacts?updatedSince=${encodeURIComponent(since)}`))
        .json<Page<ApiContact>>()
        .items.map((c) => c.email);
    expect(await changed()).toEqual([]);
    await v1(k.key, 'POST', `/contacts/${a.id}/tags`, { add: [tagId] });
    expect(await changed()).toEqual(['a@example.org']);
    // A subscription change made in the app counts too.
    await t.api('PUT', `/api/contacts/${b.id}/subscriptions/${audienceId}`, {
      status: 'subscribed',
      consentAttested: true,
    });
    expect((await changed()).sort()).toEqual(['a@example.org', 'b@example.org']);
    // Removals count too; deleting a whole audience does not rewrite its members.
    await ctx.owner.query(`update contacts set updated_at = now() - interval '1 hour'`);
    await v1(k.key, 'POST', `/contacts/${a.id}/tags`, { remove: [tagId] });
    expect(await changed()).toEqual(['a@example.org']);
    await ctx.owner.query(`update contacts set updated_at = now() - interval '1 hour'`);
    expect((await t.api('DELETE', `/api/audiences/${audienceId}`)).statusCode).toBe(204);
    expect(await changed()).toEqual([]);
  });

  it('lets two upserts of one new address both succeed (AUD-245)', async () => {
    const t = await tenant(ctx);
    const k = await createKey(t, ['contacts:read', 'contacts:write']);
    const body = { email: 'race@example.org', firstName: 'R', upsert: true };
    const both = await Promise.all([
      v1(k.key, 'POST', '/contacts', body),
      v1(k.key, 'POST', '/contacts', body),
    ]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 201]);
  });

  it("never reaches another organisation's contacts", async () => {
    const a = await tenant(ctx, 'Alice');
    const b = await tenant(ctx, 'Bob');
    const bContact = await created(b, '/api/contacts', { email: 'bob@example.org' });
    const k = await createKey(a, ['contacts:read', 'contacts:write']);
    expect((await v1(k.key, 'GET', `/contacts/${bContact}`)).statusCode).toBe(404);
    expect((await v1(k.key, 'PATCH', `/contacts/${bContact}`, { firstName: 'X' })).statusCode).toBe(
      404,
    );
    expect((await v1(k.key, 'DELETE', `/contacts/${bContact}`)).statusCode).toBe(404);
    const list = (await v1(k.key, 'GET', '/contacts')).json<Page<ApiContact>>();
    expect(list.items).toHaveLength(0);
  });
});

describe('limits and logs', () => {
  it('rate limits per key with headers, and wrong keys per IP', async () => {
    const t = await tenant(ctx);
    const k = await createKey(t, ['contacts:read']);
    const first = await v1(k.key, 'GET', '/tags');
    expect(first.headers['ratelimit-limit']).toBe('120');
    expect(first.headers['ratelimit-remaining']).toBe('119');
    let last = first;
    for (let i = 0; i < 120; i += 1) last = await v1(k.key, 'GET', '/tags');
    expect(last.statusCode).toBe(429);
    expect(last.headers['retry-after']).toBeDefined();
    // One refusal is logged per window, however many follow (AUD-247).
    await v1(k.key, 'GET', '/tags');
    const logged = await ctx.owner.query(
      `select count(*)::int as n from api_request_logs where status = 429`,
    );
    expect(logged.rows[0].n).toBe(1);

    const ip = '198.18.0.9';
    const codes: number[] = [];
    for (let i = 0; i < 31; i += 1) {
      codes.push(
        (await v1('mlr_AAAAAAAA_' + 'B'.repeat(32), 'GET', '/tags', undefined, ip)).statusCode,
      );
    }
    expect(codes.slice(0, 30).every((c) => c === 401)).toBe(true);
    expect(codes[30]).toBe(429);
    // Others behind the same address keep working (AUD-237).
    const other = await createKey(t, ['contacts:read']);
    expect((await v1(other.key, 'GET', '/audiences', undefined, ip)).statusCode).toBe(200);
    expect((await v1('not-a-key', 'GET', '/tags', undefined, ip)).statusCode).toBe(429);
  });

  it('logs requests without bodies or query values, for integrations:read', async () => {
    const t = await tenant(ctx);
    const k = await createKey(t, ['contacts:read', 'contacts:write']);
    await v1(k.key, 'GET', '/contacts?email=secret@example.org');
    await v1(k.key, 'POST', '/contacts', { email: 'bad' });
    const log = (await t.api('GET', '/api/integrations/api-logs')).json<Page<ApiRequestLogEntry>>();
    expect(log.items.map((l) => [l.method, l.route, l.status, l.errorCode])).toEqual([
      ['POST', '/api/v1/contacts', 400, 'VALIDATION_FAILED'],
      ['GET', '/api/v1/contacts', 200, null],
    ]);
    expect(JSON.stringify(log)).not.toContain('secret@example.org');
    const raw = await ctx.owner.query('select * from api_request_logs');
    expect(JSON.stringify(raw.rows)).not.toContain('secret@example.org');
  });

  it('describes every v1 route in the OpenAPI document', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/v1/openapi.json' });
    expect(res.statusCode).toBe(200);
    const doc = res.json<{ paths: Record<string, Record<string, unknown>> }>();
    const described = new Set(
      Object.entries(doc.paths).flatMap(([path, ops]) =>
        Object.keys(ops)
          .filter((m) => m !== 'parameters')
          .map((m) => `${m.toUpperCase()} /api/v1${path.replace(/\{(\w+)\}/g, ':$1')}`),
      ),
    );
    const actual = registeredV1Routes;
    expect(actual.size).toBeGreaterThan(5);
    for (const r of actual) {
      if (r.endsWith('/openapi.json')) continue;
      expect(described.has(r), `${r} is not in the OpenAPI document`).toBe(true);
    }
    for (const d of described) expect(actual.has(d), `${d} is described but missing`).toBe(true);
  });
});
