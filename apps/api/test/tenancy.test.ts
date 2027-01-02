import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import type { MeResponse } from '@mailora/shared';
import { withTenant } from '../src/db/tenant.js';
import { memberships, organisations } from '../src/db/schema/index.js';
import { inActiveOrganisation } from '../src/lib/organisation-scope.js';
import { as, createTestContext, register, resetDatabase, type TestContext } from './helpers.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx.close());
beforeEach(async () => resetDatabase(ctx.owner));

async function twoTenants() {
  const alice = await register(ctx.app, { name: 'Alice', organisationName: 'Alpha Ltd' });
  const bob = await register(ctx.app, { name: 'Bob', organisationName: 'Bravo Ltd' });
  return {
    alice: { ...alice, orgId: alice.me.activeOrganisation!.id, userId: alice.me.user.id },
    bob: { ...bob, orgId: bob.me.activeOrganisation!.id, userId: bob.me.user.id },
  };
}

describe('API tenant isolation', () => {
  it('cannot switch into an organisation the user does not belong to', async () => {
    const { alice, bob } = await twoTenants();
    const res = await as(ctx.app, bob.cookie)('POST', '/api/organisations/switch', {
      organisationId: alice.orgId,
    });
    expect(res.statusCode).toBe(403);
    const me = await as(ctx.app, bob.cookie)('GET', '/api/auth/me');
    expect(me.json<MeResponse>().activeOrganisation?.id).toBe(bob.orgId);
  });

  it('gives the same answer for a foreign and a non-existent organisation id', async () => {
    const { alice, bob } = await twoTenants();
    const foreign = await as(ctx.app, bob.cookie)('POST', '/api/organisations/switch', {
      organisationId: alice.orgId,
    });
    const missing = await as(ctx.app, bob.cookie)('POST', '/api/organisations/switch', {
      organisationId: '00000000-0000-4000-8000-000000000000',
    });
    expect(foreign.statusCode).toBe(missing.statusCode);
    expect(foreign.json()).toEqual(missing.json());
  });

  it('lists only members of the active organisation', async () => {
    const { alice, bob } = await twoTenants();
    const res = await as(ctx.app, bob.cookie)('GET', '/api/organisation/members');
    expect(res.statusCode).toBe(200);
    const emails = res.json().members.map((m: { email: string }) => m.email);
    expect(emails).toEqual([bob.email]);
    expect(emails).not.toContain(alice.email);
  });

  it('lists only organisations the user belongs to', async () => {
    const { bob } = await twoTenants();
    const res = await as(ctx.app, bob.cookie)('GET', '/api/organisations');
    expect(res.json().organisations.map((o: { name: string }) => o.name)).toEqual(['Bravo Ltd']);
  });

  it('creates a second organisation, switches to it, and keeps members separate', async () => {
    const { alice } = await twoTenants();
    const call = as(ctx.app, alice.cookie);
    const created = await call('POST', '/api/organisations', { name: 'Alpha Labs' });
    expect(created.statusCode).toBe(201);
    const me = created.json<MeResponse>();
    expect(me.organisations.map((o) => o.name)).toEqual(['Alpha Labs', 'Alpha Ltd']);
    expect(me.activeOrganisation?.name).toBe('Alpha Labs');

    await call('POST', '/api/organisations/switch', { organisationId: alice.orgId });
    const after = await call('GET', '/api/auth/me');
    expect(after.json<MeResponse>().activeOrganisation?.id).toBe(alice.orgId);
  });

  it('revokes access immediately when the membership is removed', async () => {
    const { bob } = await twoTenants();
    await ctx.owner.query('DELETE FROM memberships WHERE user_id = $1', [bob.userId]);
    const res = await as(ctx.app, bob.cookie)('GET', '/api/organisation/members');
    expect(res.statusCode).toBe(403);
    const me = await as(ctx.app, bob.cookie)('GET', '/api/auth/me');
    expect(me.json<MeResponse>().activeOrganisation).toBeNull();
  });

  it('blocks access to a suspended organisation', async () => {
    const { bob } = await twoTenants();
    await ctx.owner.query("UPDATE organisations SET status = 'suspended' WHERE id = $1", [
      bob.orgId,
    ]);
    const res = await as(ctx.app, bob.cookie)('GET', '/api/organisation/members');
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('ORGANISATION_SUSPENDED');
  });
});

describe('role enforcement', () => {
  it('denies an operation the member role does not grant', async () => {
    const { alice } = await twoTenants();
    await ctx.owner.query("UPDATE memberships SET role = 'read_only' WHERE user_id = $1", [
      alice.userId,
    ]);
    const auth = {
      sessionId: 'n/a',
      activeOrganisationId: alice.orgId,
      user: {
        id: alice.userId,
        name: 'Alice',
        email: alice.email,
        emailVerified: false,
        pendingEmail: null,
        mfaEnabled: false,
      },
    };
    await expect(
      inActiveOrganisation(ctx.database.db, auth, 'billing:manage', async () => 'ran'),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    await expect(
      inActiveOrganisation(ctx.database.db, auth, 'members:read', async () => 'ran'),
    ).resolves.toBe('ran');
  });
});

describe('database row-level security (application role)', () => {
  it('hides every tenant row when no tenant context is set', async () => {
    await twoTenants();
    const rows = await ctx.database.db.select().from(organisations);
    expect(rows).toEqual([]);
    const memberRows = await ctx.database.db.select().from(memberships);
    expect(memberRows).toEqual([]);
  });

  it('only exposes the scoped organisation', async () => {
    const { alice, bob } = await twoTenants();
    const visible = await withTenant(
      ctx.database.db,
      { organisationId: bob.orgId, userId: null },
      (tx) => tx.select({ id: organisations.id }).from(organisations),
    );
    expect(visible.map((r) => r.id)).toEqual([bob.orgId]);
    expect(visible.map((r) => r.id)).not.toContain(alice.orgId);
  });

  it('rejects writing a membership into another organisation', async () => {
    const { alice, bob } = await twoTenants();
    await expect(
      withTenant(ctx.database.db, { organisationId: bob.orgId, userId: bob.userId }, (tx) =>
        tx
          .insert(memberships)
          .values({ organisationId: alice.orgId, userId: bob.userId, role: 'owner' }),
      ),
    ).rejects.toThrow();
    const { rows } = await ctx.owner.query(
      'SELECT count(*)::int AS n FROM memberships WHERE organisation_id = $1',
      [alice.orgId],
    );
    expect(rows[0].n).toBe(1);
  });

  it('cannot modify another organisation even by id', async () => {
    const { alice, bob } = await twoTenants();
    await withTenant(ctx.database.db, { organisationId: bob.orgId, userId: bob.userId }, (tx) =>
      tx.execute(sql`update organisations set name = 'pwned' where id = ${alice.orgId}`),
    );
    const { rows } = await ctx.owner.query('SELECT name FROM organisations WHERE id = $1', [
      alice.orgId,
    ]);
    expect(rows[0].name).toBe('Alpha Ltd');
  });

  it('keeps the audit log append-only for the application', async () => {
    const { bob } = await twoTenants();
    await withTenant(ctx.database.db, { organisationId: bob.orgId, userId: bob.userId }, (tx) =>
      tx.execute(sql`update audit_logs set action = 'tampered'`),
    );
    await withTenant(ctx.database.db, { organisationId: bob.orgId, userId: bob.userId }, (tx) =>
      tx.execute(sql`delete from audit_logs`),
    );
    const { rows } = await ctx.owner.query(
      "SELECT count(*)::int AS total, count(*) FILTER (WHERE action = 'tampered')::int AS tampered FROM audit_logs",
    );
    expect(rows[0].total).toBeGreaterThan(0);
    expect(rows[0].tampered).toBe(0);
  });

  it('does not leak tenant context between pooled transactions', async () => {
    const { bob } = await twoTenants();
    await withTenant(
      ctx.database.db,
      { organisationId: bob.orgId, userId: bob.userId },
      async () => {},
    );
    const result = await ctx.database.db.execute(
      sql`select current_setting('app.org_id', true) as org`,
    );
    expect([null, '']).toContain(result.rows[0]?.org);
  });

  it('connects as a role that cannot bypass RLS', async () => {
    const result = await ctx.database.db.execute(
      sql`select rolsuper, rolbypassrls from pg_roles where rolname = current_user`,
    );
    expect(result.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });
});

describe('schema guards', () => {
  // ORDER BY ... DESC means NULLS FIRST and ASC means NULLS LAST, and the
  // planner uses an index for an ordering only when the null order matches
  // too, so a DESC NULLS LAST (or ASC NULLS FIRST) index makes every list sort
  // the organisation's rows (slice 21b, AUD-334, AUD-348). PostgreSQL prints
  // plain DESC for DESC NULLS FIRST, so any "NULLS FIRST" shown is ascending.
  it('builds index columns in the null order the queries use', async () => {
    const result = await ctx.database.db.execute<{ indexname: string }>(
      sql`select indexname from pg_indexes
           where schemaname = 'public' and indexdef ~* '(desc nulls last|nulls first)'`,
    );
    expect(result.rows.map((r) => r.indexname)).toEqual([]);
  });

  // What the migrations narrowed for the application role. CI re-runs
  // scripts/setup-local-db.sh after the suite and runs this again, so a setup
  // script that widens them (AUD-272) fails the build.
  it('keeps the application role to the privileges the migrations grant', async () => {
    const expected: Record<string, string[]> = {
      admin_sessions: [],
      platform_admins: [],
      // Real email from a staging server (ADR-0038): functions only.
      live_email_windows: [],
      // Two-factor secrets and recovery-code hashes: functions only (slice 22b).
      user_mfa: [],
      // Kept by triggers (AUD-337): read only.
      audience_counts: ['SELECT'],
      audience_count_changes: ['SELECT'],
      // Images (slice 11b): name and alt are the only columns updated (below);
      // the file-deletion queue is reached only through functions.
      images: ['DELETE', 'INSERT', 'SELECT'],
      storage_deletions: [],
      // Step retention's position: the purge function only (AUD-202).
      automation_step_retention: [],
      user_recovery_codes: [],
      billing_events: [],
      form_confirmation_limits: [],
      automation_node_counts: ['SELECT'],
      automation_run_counts: ['SELECT'],
      plans: ['SELECT'],
      platform_settings: ['SELECT'],
      platform_errors: ['INSERT'],
      billing_invoices: ['INSERT', 'SELECT'],
      // Added to, never changed: the app cannot hand back used tests (AUD-614).
      test_send_usage: ['INSERT', 'SELECT'],
      organisations: ['DELETE', 'INSERT', 'SELECT'],
      users: ['DELETE', 'INSERT'],
    };
    const privileges = ['SELECT', 'INSERT', 'UPDATE', 'DELETE'];
    const actual: Record<string, string[]> = {};
    for (const table of Object.keys(expected)) {
      const res = await ctx.owner.query<{ p: string }>(
        `select p from unnest($2::text[]) p where has_table_privilege('mailora_app', $1, p)`,
        [`public.${table}`, privileges],
      );
      actual[table] = res.rows.map((r) => r.p).sort();
    }
    expect(actual).toEqual(expected);
    // Column grants: hashes are read only through a function, and only the
    // super-admin functions lock users or change an organisation's status.
    const column = async (table: string, col: string, p: string) =>
      (
        await ctx.owner.query<{ ok: boolean }>(
          `select has_column_privilege('mailora_app', $1, $2, $3) as ok`,
          [`public.${table}`, col, p],
        )
      ).rows[0]!.ok;
    expect(await column('users', 'password_hash', 'SELECT')).toBe(false);
    expect(await column('users', 'locked_at', 'SELECT')).toBe(true);
    expect(await column('users', 'locked_at', 'UPDATE')).toBe(false);
    expect(await column('users', 'email', 'UPDATE')).toBe(true);
    // The requested new address (slice 22a, migration 0030).
    expect(await column('users', 'pending_email', 'SELECT')).toBe(true);
    expect(await column('users', 'pending_email', 'UPDATE')).toBe(true);
    expect(await column('users', 'pending_email_expires_at', 'SELECT')).toBe(true);
    expect(await column('users', 'pending_email_expires_at', 'UPDATE')).toBe(true);
    // Kept by the two-factor functions only.
    expect(await column('users', 'mfa_enabled_at', 'SELECT')).toBe(true);
    expect(await column('users', 'mfa_enabled_at', 'UPDATE')).toBe(false);
    expect(await column('organisations', 'name', 'UPDATE')).toBe(true);
    expect(await column('images', 'name', 'UPDATE')).toBe(true);
    expect(await column('images', 'alt', 'UPDATE')).toBe(true);
    expect(await column('images', 'storage_key', 'UPDATE')).toBe(false);
    expect(await column('images', 'bytes', 'UPDATE')).toBe(false);
    expect(await column('organisations', 'id', 'UPDATE')).toBe(false);
    // The two-factor requirement is set through the API; the status only by administrators (AUD-400).
    expect(await column('organisations', 'require_mfa', 'UPDATE')).toBe(true);
    expect(await column('organisations', 'soft_bounce_limit', 'UPDATE')).toBe(true);
    expect(await column('organisations', 'status', 'UPDATE')).toBe(false);
    // Invoice numbers come only from the issuing function (migration 0026).
    const seq = await ctx.owner.query<{ ok: boolean }>(
      `select has_sequence_privilege('mailora_app', 'public.billing_invoice_number_seq', 'USAGE') as ok`,
    );
    expect(seq.rows[0]!.ok).toBe(false);
  });
});
