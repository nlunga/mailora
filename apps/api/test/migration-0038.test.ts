/**
 * Migration 0038's data steps (AUD-451): the backfill of `contact_id` and the
 * one-off erasure of deliveries held for contacts deleted before it. Runs the
 * migration's own statements against rows set up as they were before it.
 */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { createTestContext, resetDatabase, type TestContext } from './helpers.js';
import { tenant, type Tenant } from './tenant-helpers.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx.close());
beforeEach(async () => resetDatabase(ctx.owner));

const statements = readFileSync(
  new URL('../drizzle/0038_retention_and_erasure.sql', import.meta.url),
  'utf8',
)
  .split('--> statement-breakpoint')
  .map((s) => s.trim());
const step = (start: string) => {
  const found = statements.filter((s) => s.replace(/^(--[^\n]*\n)+/, '').startsWith(start));
  expect(found, start).toHaveLength(1);
  return found[0]!;
};
const backfill = step('UPDATE webhook_deliveries\nSET contact_id');
const eraseDeleted = step('UPDATE webhook_deliveries d');

async function setUp(t: Tenant) {
  const endpoint = await t.api('POST', '/api/integrations/webhooks', {
    url: 'https://hooks.example.com/mailora',
    events: ['contact.created', 'contact.deleted'],
  });
  expect(endpoint.statusCode, endpoint.body).toBe(201);
  const ids: string[] = [];
  for (const email of ['kept@example.org', 'gone@example.org']) {
    const res = await t.api('POST', '/api/contacts', { email });
    expect(res.statusCode, res.body).toBe(201);
    ids.push(res.json<{ id: string }>().id);
  }
  return { endpointId: endpoint.json<{ endpoint: { id: string } }>().endpoint.id, ids };
}

it('backfills the contact, then erases what is held for contacts already deleted', async () => {
  const t = await tenant(ctx);
  const other = await tenant(ctx, 'Other');
  const { endpointId, ids } = await setUp(t);
  const [kept, gone] = ids as [string, string];
  await setUp(other);
  // Before 0038: no contact recorded; a contact deleted without erasure; a
  // contact.deleted already delivered and one still waiting; a ping.
  await ctx.owner.query(`update webhook_deliveries set contact_id = null`);
  await ctx.owner.query(`delete from contacts where id = $1`, [gone]);
  const deletedEvent = (status: 'succeeded' | 'pending') =>
    ctx.owner.query(
      `insert into webhook_deliveries (organisation_id, endpoint_id, event_id, event_type, payload, status, next_attempt_at)
       values ($1, $2, gen_random_uuid(), 'contact.deleted',
         jsonb_build_object('type', 'contact.deleted', 'data', jsonb_build_object('contact', jsonb_build_object('id', $3::text, 'email', 'gone@example.org'))),
         $4, case when $4 = 'pending' then now() end)`,
      [t.orgId, endpointId, gone, status],
    );
  await deletedEvent('succeeded');
  await deletedEvent('pending');
  await ctx.owner.query(
    `insert into webhook_deliveries (organisation_id, endpoint_id, event_id, event_type, payload)
     values ($1, $2, gen_random_uuid(), 'ping', '{"type": "ping", "data": {"contact": {"id": "not-a-uuid"}}}')`,
    [t.orgId, endpointId],
  );

  await ctx.owner.query(backfill);
  await ctx.owner.query(eraseDeleted);

  const rows = (
    await ctx.owner.query<{
      organisation_id: string;
      event_type: string;
      status: string;
      contact_id: string | null;
      data: Record<string, unknown>;
    }>(
      `select organisation_id, event_type, status, contact_id, payload->'data' as data
       from webhook_deliveries order by id`,
    )
  ).rows;
  const mine = rows.filter((r) => r.organisation_id === t.orgId);
  expect(mine.map((r) => [r.event_type, r.status, r.contact_id])).toEqual([
    ['contact.created', 'pending', kept],
    ['contact.created', 'pending', gone],
    ['contact.deleted', 'succeeded', gone],
    ['contact.deleted', 'pending', gone],
    ['ping', 'pending', null],
  ]);
  // The existing contact's data stays; the deleted one's is erased.
  expect(mine[0]!.data).toMatchObject({ contact: { email: 'kept@example.org' } });
  expect(mine[1]!.data).toEqual({ contact: { id: gone }, erased: true });
  // A delivered deletion event is erased; a waiting one keeps the address to deliver it.
  expect(mine[2]!.data).toEqual({ contact: { id: gone }, erased: true });
  expect(mine[3]!.data).toMatchObject({ contact: { email: 'gone@example.org' } });
  expect(mine[3]!.data.erased).toBeUndefined();
  // The other organisation's deliveries (its own contacts still exist) are only backfilled.
  const theirs = rows.filter((r) => r.organisation_id === other.orgId);
  expect(theirs).toHaveLength(2);
  expect(theirs.every((r) => r.contact_id !== null && r.data.erased === undefined)).toBe(true);
  expect(JSON.stringify(theirs)).toContain('gone@example.org');

  // Running them again changes nothing.
  expect((await ctx.owner.query(backfill)).rowCount).toBe(0);
  expect((await ctx.owner.query(eraseDeleted)).rowCount).toBe(0);
});
