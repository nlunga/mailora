import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, sql } from 'drizzle-orm';
import type pg from 'pg';
import type { AudienceSummary } from '@mailora/shared';
import { withTenant } from '../src/db/tenant.js';
import { contacts } from '../src/db/schema/index.js';
import { contactFilterConditions } from '../src/modules/contacts/filters.js';
import { foldAudienceCounts } from '../src/jobs/audience-counts.js';
import { as, createTestContext, register, resetDatabase, type TestContext } from './helpers.js';

/**
 * Audience counts kept by triggers (AUD-337) and contact search by prefix
 * through indexes (AUD-338); ADR-0021.
 */
let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx.close());
beforeEach(async () => resetDatabase(ctx.owner));

async function tenant(name = 'Alice') {
  const r = await register(ctx.app, { name, organisationName: `${name} Org` });
  return { orgId: r.me.activeOrganisation!.id, userId: r.me.user.id, api: as(ctx.app, r.cookie) };
}
type Api = Awaited<ReturnType<typeof tenant>>['api'];

async function created(api: Api, url: string, body: Record<string, unknown>): Promise<string> {
  const res = await api('POST', url, body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json<{ id: string }>().id;
}

type Counts = Record<string, Record<string, number>>;

/** What the old query counted: every membership by its effective state. */
async function recount(): Promise<Counts> {
  const { rows } = await ctx.owner.query<{ audience_id: string; state: string; n: number }>(
    `select m.audience_id,
            case when c.email_status = 'active' then m.status::text else c.email_status::text end as state,
            count(*)::int as n
       from audience_memberships m join contacts c on c.id = m.contact_id
      group by 1, 2`,
  );
  const out: Counts = {};
  for (const r of rows) (out[r.audience_id] ??= {})[r.state] = r.n;
  return out;
}

/** The kept counts of existing audiences: totals plus unfolded changes, as the list adds them. */
async function kept(): Promise<Counts> {
  const { rows } = await ctx.owner.query<{ audience_id: string; state: string; n: number }>(
    `select k.audience_id, k.state, sum(k.n)::int as n
       from (select audience_id, state, members as n from audience_counts
             union all
             select audience_id, state, delta from audience_count_changes) k
       join audiences a on a.id = k.audience_id
      group by 1, 2
     having sum(k.n) <> 0`,
  );
  const out: Counts = {};
  for (const r of rows) (out[r.audience_id] ??= {})[r.state] = r.n;
  return out;
}

const pendingChanges = async () =>
  Number(
    (await ctx.owner.query<{ n: string }>('select count(*) as n from audience_count_changes'))
      .rows[0]!.n,
  );

/** Kept equals a recount, and still does after folding the changes. */
async function expectInStep() {
  expect(await kept()).toEqual(await recount());
  await foldAudienceCounts(ctx.database.db);
  expect(await pendingChanges()).toBe(0);
  expect(await kept()).toEqual(await recount());
}

/** Whether a query is still waiting for a lock after a while. */
async function stillWaiting(query: Promise<unknown>, ms = 300): Promise<boolean> {
  let done = false;
  void query.then(
    () => (done = true),
    () => (done = true),
  );
  await new Promise((r) => setTimeout(r, ms));
  return !done;
}

async function withClients<T>(fn: (a: pg.PoolClient, b: pg.PoolClient) => Promise<T>) {
  const a = await ctx.owner.connect();
  const b = await ctx.owner.connect();
  try {
    return await fn(a, b);
  } finally {
    await a.query('rollback').catch(() => {});
    await b.query('rollback').catch(() => {});
    a.release();
    b.release();
  }
}

async function seedContacts(orgId: string, n: number): Promise<string[]> {
  const { rows } = await ctx.owner.query<{ id: string }>(
    `insert into contacts (organisation_id, email)
     select $1, 'seed-' || gen_random_uuid() || '@example.com' from generate_series(1, $2::int) g
     returning id`,
    [orgId, n],
  );
  return rows.map((r) => r.id).sort();
}

const joinSql = `insert into audience_memberships (organisation_id, audience_id, contact_id, status, source)
                 values ($1, $2, $3, 'subscribed', 'manual')`;

describe('audience counts kept by triggers', () => {
  it('stay equal to a recount through every way memberships and contacts change', async () => {
    const { api } = await tenant();
    const news = await created(api, '/api/audiences', { name: 'News' });
    const offers = await created(api, '/api/audiences', { name: 'Offers' });
    const ids: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      ids.push(
        await created(api, '/api/contacts', {
          email: `c${i}@example.com`,
          subscriptions: [
            { audienceId: news, status: i % 2 ? 'pending' : 'subscribed' },
            ...(i < 3 ? [{ audienceId: offers, status: 'subscribed' }] : []),
          ],
          consentAttested: true,
        }),
      );
    }
    await expectInStep();
    await api('PUT', `/api/contacts/${ids[0]}/subscriptions/${news}`, { status: 'unsubscribed' });
    await api('DELETE', `/api/contacts/${ids[1]}/subscriptions/${news}`);
    await expectInStep();
    await api('POST', `/api/contacts/${ids[2]}/suppress`, {});
    await expectInStep();
    // A bounce, as delivery records it.
    await ctx.owner.query(`update contacts set email_status = 'bounced' where id = $1`, [ids[3]]);
    await expectInStep();
    // Membership changes of an inactive contact.
    await api('PUT', `/api/contacts/${ids[3]}/subscriptions/${news}`, { status: 'unsubscribed' });
    await expectInStep();
    await api('POST', `/api/contacts/${ids[2]}/unsuppress`, {});
    await expectInStep();
    const bulk = (body: Record<string, unknown>) => api('POST', '/api/contacts/bulk', body);
    expect(
      (
        await bulk({
          action: 'subscribe',
          contactIds: ids.slice(3),
          audienceId: offers,
          consentAttested: true,
        })
      ).statusCode,
    ).toBe(200);
    await bulk({ action: 'unsubscribe', contactIds: ids.slice(0, 4), audienceId: offers });
    await bulk({ action: 'suppress', contactIds: [ids[4]] });
    await expectInStep();
    // Deleting contacts, active and inactive (the bounced one and the suppressed one).
    await api('DELETE', `/api/contacts/${ids[3]}`);
    await bulk({ action: 'delete', contactIds: [ids[4], ids[5]] });
    await expectInStep();
    await api('DELETE', `/api/audiences/${offers}`);
    await expectInStep();

    // The list shows them by effective state.
    const list = (await api('GET', '/api/audiences')).json<{ audiences: AudienceSummary[] }>();
    const shown = list.audiences.find((a) => a.id === news)!;
    const expected = (await recount())[news] ?? {};
    for (const [state, n] of Object.entries(shown.counts)) expect(n).toBe(expected[state] ?? 0);
  });

  it('stay equal to a recount under bulk SQL changes in both directions', async () => {
    const { orgId, api } = await tenant();
    const a = await created(api, '/api/audiences', { name: 'A' });
    const b = await created(api, '/api/audiences', { name: 'B' });
    // random() below, from a fixed seed so a failure can be repeated. One
    // client, so the seed and the statements share a session.
    const db = await ctx.owner.connect();
    try {
      await db.query('select setseed(0.42)');
      await db.query(
        `insert into contacts (organisation_id, email)
         select $1, 'bulk' || g || '@example.com' from generate_series(1, 300) g`,
        [orgId],
      );
      await db.query(
        `insert into audience_memberships (organisation_id, audience_id, contact_id, status, source)
         select organisation_id, case when random() < 0.5 then $2::uuid else $3::uuid end, id,
                (array['subscribed','pending','unsubscribed'])[1 + floor(random() * 3)::int]::subscription_status,
                'import'
           from contacts where organisation_id = $1 order by email`,
        [orgId, a, b],
      );
      await expectInStep();
      await db.query(
        `update contacts set email_status = (case when random() < 0.5 then 'bounced' else 'suppressed' end)::contact_email_status
          where id in (select id from contacts where organisation_id = $1 order by email)
            and random() < 0.3`,
        [orgId],
      );
      await expectInStep();
      await db.query(
        `update audience_memberships set status = 'unsubscribed' where organisation_id = $1 and random() < 0.3`,
        [orgId],
      );
      await db.query(
        `update audience_memberships set audience_id = case when audience_id = $2::uuid then $3::uuid else $2::uuid end
          where organisation_id = $1 and random() < 0.1
            and not exists (select 1 from audience_memberships o where o.contact_id = audience_memberships.contact_id
                            and o.audience_id <> audience_memberships.audience_id)`,
        [orgId, a, b],
      );
      await expectInStep();
      // Imports skip existing memberships; automations re-subscribe them.
      await db.query(
        `insert into audience_memberships (organisation_id, audience_id, contact_id, status, source)
         select organisation_id, $2, id, 'pending', 'import' from contacts where organisation_id = $1
         on conflict (audience_id, contact_id) do nothing`,
        [orgId, a],
      );
      await db.query(
        `insert into audience_memberships (organisation_id, audience_id, contact_id, status, source)
         select organisation_id, $2, id, 'subscribed', 'automation' from contacts
          where organisation_id = $1 and random() < 0.5
         on conflict (audience_id, contact_id) do update set status = 'subscribed'`,
        [orgId, b],
      );
      await expectInStep();
      // A membership moved between contacts, one active and one inactive.
      await db.query(
        `with pair as (
           select (select id from contacts where organisation_id = $1 and email_status = 'active'
                    and exists (select 1 from audience_memberships m where m.contact_id = contacts.id and m.audience_id = $2)
                    order by email limit 1) as from_id,
                  (select id from contacts where organisation_id = $1 and email_status <> 'active'
                    and not exists (select 1 from audience_memberships m where m.contact_id = contacts.id and m.audience_id = $2)
                    order by email limit 1) as to_id)
         update audience_memberships m set contact_id = pair.to_id
           from pair where m.audience_id = $2 and m.contact_id = pair.from_id and pair.to_id is not null`,
        [orgId, a],
      );
      await expectInStep();
      await db.query(
        `update contacts set email_status = 'active' where organisation_id = $1 and random() < 0.5`,
        [orgId],
      );
      await db.query(`delete from contacts where organisation_id = $1 and random() < 0.3`, [orgId]);
      await expectInStep();
      await db.query(`delete from audience_memberships where audience_id = $1`, [a]);
      await expectInStep();
    } finally {
      db.release();
    }
  });

  it('go with a deleted organisation and leave others alone', async () => {
    const alice = await tenant('Alice');
    const bob = await tenant('Bob');
    for (const t of [alice, bob]) {
      const id = await created(t.api, '/api/audiences', { name: 'News' });
      await created(t.api, '/api/contacts', {
        email: 'x@example.com',
        subscriptions: [{ audienceId: id, status: 'pending' }],
      });
    }
    await ctx.owner.query('delete from organisations where id = $1', [alice.orgId]);
    const left = await ctx.owner.query<{ organisation_id: string }>(
      `select distinct organisation_id from audience_counts
       union select distinct organisation_id from audience_count_changes`,
    );
    expect(left.rows.map((r) => r.organisation_id)).toEqual([bob.orgId]);
    await expectInStep();
  });

  it('count a change of status made while a membership is being added (and the reverse)', async () => {
    const { orgId, api } = await tenant();
    const news = await created(api, '/api/audiences', { name: 'News' });
    const [first, second] = await seedContacts(orgId, 2);

    // The bounce first: the membership's trigger waits for it, then sees it.
    await withClients(async (a, b) => {
      await b.query('begin');
      await b.query(`update contacts set email_status = 'bounced' where id = $1`, [first]);
      await a.query('begin');
      const join = a.query(joinSql, [orgId, news, first]);
      expect(await stillWaiting(join)).toBe(true);
      await b.query('commit');
      await join;
      await a.query('commit');
    });
    await expectInStep();

    // The membership first: the bounce waits for it, then its trigger sees it.
    await withClients(async (a, b) => {
      await a.query('begin');
      await a.query(joinSql, [orgId, news, second]);
      await b.query('begin');
      const bounce = b.query(`update contacts set email_status = 'bounced' where id = $1`, [
        second,
      ]);
      expect(await stillWaiting(bounce)).toBe(true);
      await a.query('commit');
      await bounce;
      await b.query('commit');
    });
    await expectInStep();

    // The contact touched later than this transaction began: the touch trigger
    // skips it (updated_at < now() is false) and takes no lock, so only the
    // count trigger's own FOR SHARE makes it wait for the bounce.
    const [third] = await seedContacts(orgId, 1);
    await ctx.owner.query(
      `update contacts set updated_at = now() + interval '1 hour' where id = $1`,
      [third],
    );
    await withClients(async (a, b) => {
      await b.query('begin');
      await b.query(`update contacts set email_status = 'bounced' where id = $1`, [third]);
      await a.query('begin');
      const join = a.query(joinSql, [orgId, news, third]);
      expect(await stillWaiting(join)).toBe(true);
      await b.query('commit');
      await join;
      await a.query('commit');
    });
    await expectInStep();
    expect((await kept())[news]).toEqual({ bounced: 3 });
  });

  it('never make membership writers wait for each other over counts', async () => {
    const { orgId, api } = await tenant();
    const x = await created(api, '/api/audiences', { name: 'X' });
    const y = await created(api, '/api/audiences', { name: 'Y' });
    const [c1, c2, c3, c4] = await seedContacts(orgId, 4);
    // Shared counter rows, taken in opposite orders: with locked counters
    // the second pair of inserts would deadlock.
    await withClients(async (a, b) => {
      await a.query('begin');
      await b.query('begin');
      await a.query(joinSql, [orgId, x, c1]);
      await b.query(joinSql, [orgId, y, c2]);
      const third = a.query(joinSql, [orgId, y, c3]);
      expect(await stillWaiting(third, 200)).toBe(false);
      const fourth = b.query(joinSql, [orgId, x, c4]);
      expect(await stillWaiting(fourth, 200)).toBe(false);
      await a.query('commit');
      await b.query('commit');
    });
    await expectInStep();
  });

  it('can be rebuilt from the memberships, and the list never shows a negative count', async () => {
    const { orgId, api } = await tenant();
    const news = await created(api, '/api/audiences', { name: 'News' });
    await created(api, '/api/contacts', {
      email: 'x@example.com',
      subscriptions: [{ audienceId: news, status: 'pending' }],
    });
    // Drift, as manual SQL around the triggers would cause.
    await ctx.owner.query(
      `insert into audience_count_changes (organisation_id, audience_id, state, delta)
       values ($1, $2, 'pending', -3), ($1, $2, 'subscribed', 2)`,
      [orgId, news],
    );
    const shown = async () =>
      (await api('GET', '/api/audiences'))
        .json<{ audiences: AudienceSummary[] }>()
        .audiences.find((a) => a.id === news)!.counts;
    expect(await shown()).toMatchObject({ pending: 0, subscribed: 2 });
    await ctx.owner.query('select audience_counts_rebuild($1)', [orgId]);
    expect(await pendingChanges()).toBe(0);
    expect(await shown()).toMatchObject({ pending: 1, subscribed: 0 });
    await expectInStep();
  });

  it('are read only and private to each organisation', async () => {
    const alice = await tenant('Alice');
    const bob = await tenant('Bob');
    const theirs = await created(bob.api, '/api/audiences', { name: 'Theirs' });
    await created(bob.api, '/api/contacts', {
      email: 'x@example.com',
      subscriptions: [{ audienceId: theirs, status: 'pending' }],
    });
    const asAlice = <T>(q: ReturnType<typeof sql>) =>
      withTenant(ctx.database.db, { organisationId: alice.orgId, userId: alice.userId }, (tx) =>
        tx.execute<T & Record<string, unknown>>(q),
      );
    const seen = await asAlice<{ n: number }>(
      sql`select (select count(*) from audience_counts)::int
               + (select count(*) from audience_count_changes)::int as n`,
    );
    expect(seen.rows[0]).toEqual({ n: 0 });
    for (const statement of [
      sql`update audience_counts set members = 999`,
      sql`insert into audience_count_changes (organisation_id, audience_id, state, delta)
          values (${alice.orgId}, ${theirs}, 'pending', 5)`,
      sql`select audience_counts_rebuild(null)`,
    ]) {
      await expect(asAlice(statement)).rejects.toMatchObject({ cause: { code: '42501' } });
    }
    // The worker may fold, which only moves sums.
    await expect(asAlice(sql`select audience_counts_compact(10)`)).resolves.toBeDefined();
  });
});

describe('contact search through indexes under row-level security', () => {
  it('uses the prefix indexes as ranges for the search the list runs', async () => {
    const { orgId, userId } = await tenant();
    await ctx.owner.query(
      `insert into contacts (organisation_id, email, first_name, last_name)
       select $1, 'p' || g || '@d' || (g % 50) || '.example', 'First' || g, 'Last' || g
         from generate_series(1, 2000) g`,
      [orgId],
    );
    await ctx.owner.query('analyze contacts');
    const plan = await withTenant(
      ctx.database.db,
      { organisationId: orgId, userId },
      async (tx) => {
        // The question is whether the indexes may be used at all under FORCE RLS
        // (LIKE or an expression on the column would leave only a filter), so
        // rule out the sequential scan.
        await tx.execute(sql`set local enable_seqscan = off`);
        const where = and(...contactFilterConditions(orgId, { search: ' @ADA  Love ' }));
        const res = await tx.execute<{ 'QUERY PLAN': string }>(
          sql`explain select ${contacts.id} from ${contacts} where ${where}`,
        );
        return res.rows.map((r) => r['QUERY PLAN']).join('\n');
      },
    );
    for (const index of [
      'contacts_org_email_prefix_idx',
      'contacts_org_domain_prefix_idx',
      'contacts_org_name_prefix_idx',
      'contacts_org_last_name_prefix_idx',
    ]) {
      expect(plan, plan).toContain(index);
    }
    // Each one as a range on a constant, not a filter after reading the rows.
    expect(plan.match(/Index Cond: .*~>=~/g), plan).toHaveLength(4);
    expect(plan, plan).toContain("'ada love'");
  });
});
