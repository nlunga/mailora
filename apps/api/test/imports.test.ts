import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ContactDetail,
  ImportDetail,
  ImportSummary,
  OrganisationRole,
  Page,
} from '@mailora/shared';
import type { Database } from '../src/db/client.js';
import { withTenant } from '../src/db/tenant.js';
import { contactImportRows } from '../src/db/schema/index.js';
import { QUEUES, type ContactImportJob } from '../src/jobs/queue.js';
import { failStalledImports, purgeExpiredImportRows } from '../src/jobs/session-cleanup.js';
import { processContactImport } from '../src/modules/imports/process.js';
import {
  COOKIE,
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
  ctx = await createTestContext({ IMPORT_MAX_ROWS: '50', IMPORT_MAX_BYTES: '20000' });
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

function upload(
  cookie: string,
  payload: string | Buffer,
  { fileName = 'contacts.csv', type = 'text/csv' }: { fileName?: string; type?: string } = {},
) {
  return ctx.app.inject({
    method: 'POST',
    url: `/api/imports?fileName=${encodeURIComponent(fileName)}`,
    headers: { origin: ORIGIN, 'content-type': type },
    cookies: { [COOKIE]: cookie },
    payload,
  });
}

async function uploaded(t: Tenant, csv: string): Promise<ImportDetail> {
  const res = await upload(t.cookie, csv);
  expect(res.statusCode, res.body).toBe(201);
  return res.json<ImportDetail>();
}

async function created(api: Api, url: string, body: Record<string, unknown>): Promise<string> {
  const res = await api('POST', url, body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json<{ id: string }>().id;
}

/** Run every queued import job the way the worker does. */
async function runImports(options: { batchSize?: number; db?: Database } = {}) {
  for (;;) {
    const jobs = await ctx.jobs.fetch<ContactImportJob>(QUEUES.contactImport.name, {
      batchSize: 10,
    });
    if (jobs.length === 0) return;
    for (const job of jobs) {
      await processContactImport(options.db ?? ctx.database.db, job.data, options);
      await ctx.jobs.complete(QUEUES.contactImport.name, job.id);
    }
  }
}

async function start(api: Api, id: string, body: Record<string, unknown>) {
  const res = await api('POST', `/api/imports/${id}/start`, body);
  expect(res.statusCode, res.body).toBe(200);
}

const getImport = async (api: Api, id: string) => {
  const res = await api('GET', `/api/imports/${id}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json<ImportDetail>();
};

async function contactByEmail(api: Api, email: string): Promise<ContactDetail> {
  const res = await api('GET', `/api/contacts?search=${encodeURIComponent(email)}`);
  const item = res.json().items.find((c: { email: string }) => c.email === email);
  expect(item, `contact ${email}`).toBeDefined();
  return (await api('GET', `/api/contacts/${item.id}`)).json<ContactDetail>();
}

describe('upload', () => {
  it('stages a CSV and returns its headers, row count and a preview', async () => {
    const t = await tenant();
    const csv =
      '\uFEFFEmail,First name,Notes\r\na@example.com,Ann,"likes, commas"\r\nb@example.com,Bob,"two\nlines"\r\n\r\n,,\r\n';
    const imp = await uploaded(t, csv);
    expect(imp.status).toBe('uploaded');
    expect(imp.headers).toEqual(['Email', 'First name', 'Notes']);
    // Blank lines and rows of empty cells are skipped.
    expect(imp.totalRows).toBe(2);
    expect(imp.preview).toEqual([
      ['a@example.com', 'Ann', 'likes, commas'],
      ['b@example.com', 'Bob', 'two\nlines'],
    ]);
    expect(imp.createdByName).toBe('Alice');
  });

  it('detects semicolon and tab delimiters and names blank headers', async () => {
    const t = await tenant();
    const semi = await uploaded(t, 'email;name;\na@example.com;"Ann; A";x\n');
    expect(semi.headers).toEqual(['email', 'name', 'Column 3']);
    expect(semi.preview[0]).toEqual(['a@example.com', 'Ann; A', 'x']);
    const tab = await uploaded(t, 'email\tname\na@example.com\tAnn\n');
    expect(tab.headers).toEqual(['email', 'name']);
  });

  it('rejects empty files, header-only files and broken quoting without echoing content', async () => {
    const t = await tenant();
    expect((await upload(t.cookie, '')).json().error.code).toBe('IMPORT_EMPTY');
    expect((await upload(t.cookie, 'email,name\n')).json().error.code).toBe('IMPORT_NO_ROWS');
    const broken = await upload(t.cookie, 'email,name\na@example.com,"SECRET-VALUE\n');
    expect(broken.statusCode).toBe(400);
    expect(broken.json().error.code).toBe('IMPORT_INVALID_CSV');
    expect(broken.body).not.toContain('SECRET-VALUE');
  });

  it('enforces the row, size, column and content-type limits', async () => {
    const t = await tenant();
    const rows = Array.from({ length: 51 }, (_, i) => `p${i}@example.com`).join('\n');
    const tooMany = await upload(t.cookie, `email\n${rows}\n`);
    expect(tooMany.json().error.code).toBe('IMPORT_TOO_MANY_ROWS');

    const big = `email,notes\n${'a@example.com,'.padEnd(21_000, 'x')}\n`;
    // Refused from the declared Content-Length before the body is read. The
    // streamed (chunked) cut-off is covered by staging.test.ts.
    expect((await upload(t.cookie, big)).statusCode).toBe(413);

    const wide = `${Array.from({ length: 101 }, (_, i) => `c${i}`).join(',')}\n1\n`;
    expect((await upload(t.cookie, wide)).json().error.code).toBe('IMPORT_TOO_MANY_COLUMNS');
    expect((await upload(t.cookie, '{}', { type: 'application/json' })).statusCode).toBe(415);

    // Failed uploads leave nothing that counts as an open import.
    const list = (await t.api('GET', '/api/imports')).json<Page<ImportSummary>>();
    expect(list.items.every((i) => i.status === 'cancelled')).toBe(true);
  });

  it('marks rows with over-long cells as failed instead of rejecting the file', async () => {
    const t = await tenant();
    const imp = await uploaded(
      t,
      `email,notes\na@example.com,${'x'.repeat(2_001)}\nb@example.com,ok\n`,
    );
    await start(t.api, imp.id, { columns: ['email', null] });
    await runImports();
    const done = await getImport(t.api, imp.id);
    expect(done.counts).toMatchObject({ created: 1, failed: 1 });
  });

  it('reports the configured limits', async () => {
    const t = await tenant();
    expect((await t.api('GET', '/api/imports/limits')).json()).toEqual({
      maxBytes: 20000,
      maxRows: 50,
      maxColumns: 100,
    });
  });

  it('caps unfinished imports per organisation', async () => {
    const t = await tenant();
    for (let i = 0; i < 5; i += 1) await uploaded(t, 'email\na@example.com\n');
    const sixth = await upload(t.cookie, 'email\na@example.com\n');
    expect(sixth.statusCode).toBe(409);
    expect(sixth.json().error.code).toBe('LIMIT_REACHED');
  });
});

describe('start', () => {
  it('validates the mapping and options', async () => {
    const t = await tenant();
    const news = await created(t.api, '/api/audiences', { name: 'News' });
    const imp = await uploaded(t, 'email,first\na@example.com,Ann\n');
    const bad = async (body: Record<string, unknown>) => {
      const res = await t.api('POST', `/api/imports/${imp.id}/start`, body);
      expect(res.statusCode, res.body).toBe(400);
      return res.json().error.fieldErrors;
    };
    expect((await bad({ columns: [null, 'firstName'] })).columns).toBeDefined();
    expect((await bad({ columns: ['email', 'email'] })).columns).toBeDefined();
    expect((await bad({ columns: ['email'] })).columns).toBeDefined();
    expect(
      (await bad({ columns: ['email', null], audienceId: news, status: 'subscribed' }))
        .consentAttested,
    ).toBeDefined();
    expect(
      (await bad({ columns: ['email', `field:${crypto.randomUUID()}`] })).columns,
    ).toBeDefined();

    await start(t.api, imp.id, { columns: ['email', 'firstName'] });
    const again = await t.api('POST', `/api/imports/${imp.id}/start`, {
      columns: ['email', 'firstName'],
    });
    expect(again.statusCode).toBe(409);
  });
});

describe('processing', () => {
  it('creates contacts with fields, audience status and tags, and reports bad rows', async () => {
    const t = await tenant();
    const news = await created(t.api, '/api/audiences', { name: 'News' });
    const vip = await created(t.api, '/api/tags', { name: 'VIP' });
    const plan = await created(t.api, '/api/custom-fields', {
      label: 'Plan',
      key: 'plan',
      type: 'text',
    });
    const seats = await created(t.api, '/api/custom-fields', {
      label: 'Seats',
      key: 'seats',
      type: 'number',
    });
    const csv = [
      'Email,First name,Last name,Plan,Seats',
      ' Ann@Example.com ,Ann,Lee,pro,3',
      'not-an-email,Bad,Row,pro,1',
      'bob@example.com,Bob,,basic,lots',
      'ann@example.com,Duplicate,,,',
      ',No,Email,,',
      'cat@example.com,=HYPERLINK("x"),,,',
    ].join('\n');
    const imp = await uploaded(t, csv);
    await start(t.api, imp.id, {
      columns: ['email', 'firstName', 'lastName', `field:${plan}`, `field:${seats}`],
      audienceId: news,
      status: 'subscribed',
      consentAttested: true,
      tagIds: [vip],
    });
    expect((await getImport(t.api, imp.id)).status).toBe('queued');
    await runImports();

    const done = await getImport(t.api, imp.id);
    expect(done.status).toBe('completed');
    expect(done.processedRows).toBe(6);
    expect(done.counts).toEqual({ created: 2, updated: 0, unchanged: 0, skipped: 1, failed: 3 });
    expect(done.errorReportAvailable).toBe(true);
    expect(done.preview).toEqual([]);

    const ann = await contactByEmail(t.api, 'ann@example.com');
    expect(ann).toMatchObject({ firstName: 'Ann', lastName: 'Lee' });
    expect(ann.attributes).toEqual({ [plan]: 'pro', [seats]: 3 });
    expect(ann.tags.map((x) => x.name)).toEqual(['VIP']);
    expect(ann.subscriptions[0]).toMatchObject({
      audienceId: news,
      status: 'subscribed',
      source: 'import',
    });
    const kinds = ann.events.map((e) => `${e.kind}:${e.source}`).sort();
    expect(kinds).toEqual(['created:import', 'subscribed:import', 'tags_changed:import']);
    expect(ann.events.every((e) => e.metadata.importId === imp.id)).toBe(true);
    expect(ann.events.every((e) => e.actorName === 'Alice')).toBe(true);

    // Imported rows lose their raw values; problem rows keep them for the report.
    const staged = await ctx.owner.query(
      `select row_number, outcome, "values" from contact_import_rows where import_id = $1 order by row_number`,
      [imp.id],
    );
    expect(staged.rows.map((r) => [r.outcome, r.values.length > 0])).toEqual([
      ['created', false],
      ['failed', true],
      ['failed', true],
      ['skipped', true],
      ['failed', true],
      ['created', false],
    ]);

    const report = await t.api('GET', `/api/imports/${imp.id}/errors.csv`);
    expect(report.statusCode).toBe(200);
    expect(report.headers['content-type']).toContain('text/csv');
    expect(report.headers['content-disposition']).toContain('contacts-problems.csv');
    const lines = report.body
      .replace(/^\uFEFF/, '')
      .trim()
      .split('\r\n');
    expect(lines[0]).toBe('Row,Problem,Email,First name,Last name,Plan,Seats');
    expect(lines.slice(1)).toEqual([
      '3,Email address is not valid,not-an-email,Bad,Row,pro,1',
      '4,"Seats: enter a plain number, such as 42 or 3.5",bob@example.com,Bob,,basic,lots',
      '5,Duplicate of an earlier row in this file,ann@example.com,Duplicate,,,',
      '6,Email address is missing,,No,Email,,',
    ]);

    // Formula-looking values are neutralised in the export.
    const exp = await t.api('GET', '/api/contacts/export.csv');
    expect(exp.body).toContain(`cat@example.com,"'=HYPERLINK(""x"")"`);

    const audit = await ctx.owner.query(
      `select action, metadata from audit_logs where target_id = $1 order by id`,
      [imp.id],
    );
    expect(audit.rows.map((r) => r.action)).toEqual([
      'contacts.import_uploaded',
      'contacts.import_started',
      'contacts.imported',
    ]);
    expect(audit.rows[2].metadata).toMatchObject({ rows: 6, created: 2, failed: 3, skipped: 1 });
  });

  it('leaves existing contacts alone unless asked to update, and never clears with blanks', async () => {
    const t = await tenant();
    const plan = await created(t.api, '/api/custom-fields', {
      label: 'Plan',
      key: 'plan',
      type: 'text',
    });
    const id = await created(t.api, '/api/contacts', {
      email: 'ann@example.com',
      firstName: 'Ann',
      lastName: 'Lee',
      attributes: { [plan]: 'basic' },
    });
    const csv = 'email,first,last,plan\nann@example.com,Annie,,pro\n';
    const keep = await uploaded(t, csv);
    await start(t.api, keep.id, { columns: ['email', 'firstName', 'lastName', `field:${plan}`] });
    await runImports();
    expect((await getImport(t.api, keep.id)).counts).toMatchObject({ unchanged: 1, updated: 0 });
    expect((await t.api('GET', `/api/contacts/${id}`)).json()).toMatchObject({ firstName: 'Ann' });

    const update = await uploaded(t, csv);
    await start(t.api, update.id, {
      columns: ['email', 'firstName', 'lastName', `field:${plan}`],
      updateExisting: true,
    });
    await runImports();
    expect((await getImport(t.api, update.id)).counts).toMatchObject({ updated: 1 });
    const after = (await t.api('GET', `/api/contacts/${id}`)).json<ContactDetail>();
    expect(after).toMatchObject({ firstName: 'Annie', lastName: 'Lee' });
    expect(after.attributes).toEqual({ [plan]: 'pro' });
    const updated = after.events.find((e) => e.kind === 'updated');
    expect(updated?.metadata).toEqual({ fields: ['firstName', 'attributes'], importId: update.id });
  });

  it('never re-subscribes an unsubscribed contact or changes existing memberships', async () => {
    const t = await tenant();
    const news = await created(t.api, '/api/audiences', { name: 'News' });
    const gone = await created(t.api, '/api/contacts', {
      email: 'gone@example.com',
      subscriptions: [{ audienceId: news, status: 'subscribed' }],
      consentAttested: true,
    });
    await t.api('PUT', `/api/contacts/${gone}/subscriptions/${news}`, { status: 'unsubscribed' });
    const pending = await created(t.api, '/api/contacts', {
      email: 'pending@example.com',
      subscriptions: [{ audienceId: news, status: 'pending' }],
    });
    const imp = await uploaded(
      t,
      'email\ngone@example.com\npending@example.com\nnew@example.com\n',
    );
    await start(t.api, imp.id, {
      columns: ['email'],
      audienceId: news,
      status: 'subscribed',
      consentAttested: true,
    });
    await runImports();
    const status = async (id: string) =>
      (await t.api('GET', `/api/contacts/${id}`)).json<ContactDetail>().subscriptions[0]!.status;
    expect(await status(gone)).toBe('unsubscribed');
    expect(await status(pending)).toBe('pending');
    expect((await contactByEmail(t.api, 'new@example.com')).subscriptions[0]!.status).toBe(
      'subscribed',
    );
  });

  it('brings back addresses on the suppression list as suppressed (AUD-046)', async () => {
    const t = await tenant();
    const id = await created(t.api, '/api/contacts', { email: 'sup@example.com' });
    await t.api('POST', `/api/contacts/${id}/suppress`, {});
    expect((await t.api('DELETE', `/api/contacts/${id}`)).statusCode).toBe(204);
    const imp = await uploaded(t, 'email\nsup@example.com\n');
    await start(t.api, imp.id, { columns: ['email'] });
    await runImports();
    const back = await contactByEmail(t.api, 'sup@example.com');
    expect(back.emailStatus).toBe('suppressed');
    expect(back.events.map((e) => e.kind).sort()).toEqual(['created', 'suppressed']);
  });

  it('resumes after a failure without importing any row twice', async () => {
    const t = await tenant();
    const emails = Array.from({ length: 7 }, (_, i) => `r${i}@example.com`);
    const imp = await uploaded(t, `email\n${emails.join('\n')}\n`);
    await start(t.api, imp.id, { columns: ['email'] });

    // A database handle whose fourth transaction (claim, plan, batch 1, then batch 2) fails.
    let calls = 0;
    const flaky = Object.create(ctx.database.db) as Database;
    flaky.transaction = ((fn: never) => {
      calls += 1;
      if (calls === 4) return Promise.reject(new Error('simulated crash'));
      return ctx.database.db.transaction(fn);
    }) as Database['transaction'];

    const [job] = await ctx.jobs.fetch<ContactImportJob>(QUEUES.contactImport.name);
    await expect(processContactImport(flaky, job!.data, { batchSize: 2 })).rejects.toThrow(
      'simulated crash',
    );
    const midway = await getImport(t.api, imp.id);
    expect(midway).toMatchObject({ status: 'processing', processedRows: 2 });

    // The retry continues from row 3.
    const result = await processContactImport(ctx.database.db, job!.data, { batchSize: 2 });
    expect(result).toEqual({ status: 'completed', processed: 5 });
    const done = await getImport(t.api, imp.id);
    expect(done.counts).toMatchObject({ created: 7, failed: 0 });
    const events = await ctx.owner.query(
      `select count(*)::int as n from contact_events where kind = 'created' and organisation_id = $1`,
      [t.orgId],
    );
    expect(events.rows[0].n).toBe(7);

    // Running the job again is a no-op.
    expect(await processContactImport(ctx.database.db, job!.data)).toEqual({
      status: 'skipped',
      reason: 'completed',
    });
  });

  it('marks an import failed after too many attempts', async () => {
    const t = await tenant();
    const imp = await uploaded(t, 'email\na@example.com\n');
    await start(t.api, imp.id, { columns: ['email'] });
    await ctx.owner.query('update contact_imports set attempts = 3 where id = $1', [imp.id]);
    await runImports();
    const done = await getImport(t.api, imp.id);
    expect(done.status).toBe('failed');
    expect(done.errorMessage).toMatch(/repeated errors/);
    expect(done.counts.created).toBe(0);
  });

  it('stops if the person who started it lost the import permission', async () => {
    const t = await tenant();
    const imp = await uploaded(t, 'email\na@example.com\n');
    await start(t.api, imp.id, { columns: ['email'] });
    await ctx.owner.query(`update memberships set role = 'analyst' where user_id = $1`, [t.userId]);
    await runImports();
    await ctx.owner.query(`update memberships set role = 'owner' where user_id = $1`, [t.userId]);
    const done = await getImport(t.api, imp.id);
    expect(done.status).toBe('failed');
    expect(done.errorMessage).toMatch(/can no longer import/);
  });
});

describe('cancel and purge', () => {
  it('discards an upload, and stops a queued import before it runs', async () => {
    const t = await tenant();
    const a = await uploaded(t, 'email\na@example.com\n');
    expect((await t.api('POST', `/api/imports/${a.id}/cancel`)).statusCode).toBe(200);
    expect(
      (await t.api('POST', `/api/imports/${a.id}/start`, { columns: ['email'] })).statusCode,
    ).toBe(409);

    const b = await uploaded(t, 'email\nb@example.com\n');
    await start(t.api, b.id, { columns: ['email'] });
    await t.api('POST', `/api/imports/${b.id}/cancel`);
    await runImports();
    expect((await getImport(t.api, b.id)).status).toBe('cancelled');
    expect((await t.api('GET', '/api/contacts')).json().items).toEqual([]);
    expect((await t.api('POST', `/api/imports/${b.id}/cancel`)).statusCode).toBe(409);

    // The discarded upload is purged entirely; the stopped import keeps its record.
    const purged = await purgeExpiredImportRows(ctx.database.db);
    expect(purged.deleted).toBe(1);
    expect((await t.api('GET', `/api/imports/${a.id}`)).statusCode).toBe(404);
    expect((await t.api('GET', `/api/imports/${b.id}`)).statusCode).toBe(200);
  });

  it('purges row data once the retention period ends', async () => {
    const t = await tenant();
    const imp = await uploaded(t, 'email\nbad\n');
    await start(t.api, imp.id, { columns: ['email'] });
    await runImports();
    expect((await getImport(t.api, imp.id)).errorReportAvailable).toBe(true);
    // A finished import keeps its problem rows for the retention period (7 days).
    const kept = await ctx.owner.query(
      `select rows_expire_at > now() + interval '6 days 23 hours' as week,
              rows_expire_at < now() + interval '7 days 1 hour' as bounded
       from contact_imports where id = $1`,
      [imp.id],
    );
    expect(kept.rows[0]).toEqual({ week: true, bounded: true });
    expect((await purgeExpiredImportRows(ctx.database.db)).deleted).toBe(0);

    await ctx.owner.query(
      `update contact_imports set rows_expire_at = now() - interval '1 minute'`,
    );
    expect((await purgeExpiredImportRows(ctx.database.db)).deleted).toBe(1);
    const after = await getImport(t.api, imp.id);
    expect(after.errorReportAvailable).toBe(false);
    expect(after.counts.failed).toBe(1);
    expect((await t.api('GET', `/api/imports/${imp.id}/errors.csv`)).statusCode).toBe(404);
  });

  it('gives the application role no way to delete import rows directly', async () => {
    const t = await tenant();
    const imp = await uploaded(t, 'email\na@example.com\n');
    const deleted = await withTenant(
      ctx.database.db,
      { organisationId: t.orgId, userId: t.userId },
      (tx) => tx.delete(contactImportRows).returning(),
    );
    expect(deleted).toEqual([]);
    expect((await getImport(t.api, imp.id)).preview).toHaveLength(1);
  });
});

describe('isolation and permissions', () => {
  it('hides one organisation’s imports and rows from another', async () => {
    const alice = await tenant('Alice');
    const bob = await tenant('Bob');
    const imp = await uploaded(alice, 'email\na@example.com\n');
    expect((await bob.api('GET', `/api/imports/${imp.id}`)).statusCode).toBe(404);
    expect(
      (await bob.api('POST', `/api/imports/${imp.id}/start`, { columns: ['email'] })).statusCode,
    ).toBe(404);
    expect((await bob.api('POST', `/api/imports/${imp.id}/cancel`)).statusCode).toBe(404);
    expect((await bob.api('GET', '/api/imports')).json().items).toEqual([]);
    const rows = await withTenant(
      ctx.database.db,
      { organisationId: bob.orgId, userId: bob.userId },
      (tx) => tx.select().from(contactImportRows),
    );
    expect(rows).toEqual([]);

    // A job naming the wrong organisation finds nothing to do.
    expect(
      await processContactImport(ctx.database.db, { organisationId: bob.orgId, importId: imp.id }),
    ).toEqual({ status: 'skipped', reason: 'not_found' });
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
    const cookie = sessionCookie(res);
    return { owner, cookie, api: as(ctx.app, cookie) };
  }

  it('lets analysts export but not import, and read-only users do neither', async () => {
    const analyst = await memberWithRole('analyst');
    expect((await upload(analyst.cookie, 'email\na@example.com\n')).statusCode).toBe(403);
    expect((await analyst.api('GET', '/api/imports')).statusCode).toBe(403);
    expect((await analyst.api('GET', '/api/contacts/export.csv')).statusCode).toBe(200);

    const reader = await memberWithRole('read_only');
    expect((await reader.api('GET', '/api/contacts/export.csv')).statusCode).toBe(403);
  });
});

describe('export', () => {
  it('exports filtered contacts with audience status, tags and custom fields', async () => {
    const t = await tenant();
    const news = await created(t.api, '/api/audiences', { name: 'News' });
    const vip = await created(t.api, '/api/tags', { name: 'VIP' });
    const plan = await created(t.api, '/api/custom-fields', {
      label: 'Plan',
      key: 'plan',
      type: 'text',
    });
    await created(t.api, '/api/contacts', {
      email: 'a@example.com',
      firstName: 'Ann, Jr',
      attributes: { [plan]: 'pro' },
      tagIds: [vip],
      subscriptions: [{ audienceId: news, status: 'pending' }],
    });
    await created(t.api, '/api/contacts', { email: 'b@example.com' });

    const all = await t.api('GET', '/api/contacts/export.csv');
    expect(all.headers['content-disposition']).toMatch(
      /attachment; filename="contacts-\d{4}-\d{2}-\d{2}\.csv"/,
    );
    const lines = all.body
      .replace(/^\uFEFF/, '')
      .trim()
      .split('\r\n');
    expect(lines[0]).toBe('email,first_name,last_name,email_status,tags,created_at,plan');
    expect(lines).toHaveLength(3);

    const inNews = await t.api('GET', `/api/contacts/export.csv?audienceId=${news}`);
    const rows = inNews.body
      .replace(/^\uFEFF/, '')
      .trim()
      .split('\r\n');
    expect(rows[0]).toBe(
      'email,first_name,last_name,email_status,audience_status,tags,created_at,plan',
    );
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatch(/^a@example\.com,"Ann, Jr",,active,pending,VIP,[^,]+,pro$/);

    const tagged = await t.api('GET', `/api/contacts/export.csv?tagId=${vip}&search=ann`);
    expect(tagged.body.trim().split('\r\n')).toHaveLength(2);

    const audit = await ctx.owner.query(
      `select metadata from audit_logs where action = 'contacts.exported' order by id`,
    );
    expect(audit.rows).toHaveLength(3);
    expect(audit.rows[2].metadata).toEqual({
      audienceId: null,
      tagId: vip,
      segmentId: null,
      state: null,
      searched: true,
    });
  });

  it('streams more than one page without repeating or dropping contacts', async () => {
    const t = await tenant();
    await ctx.owner.query(
      `insert into contacts (organisation_id, email, created_at)
       select $1, 'bulk' || g || '@example.com', now() - (g % 7) * interval '1 second'
       from generate_series(1, 1205) g`,
      [t.orgId],
    );
    const res = await t.api('GET', '/api/contacts/export.csv');
    const emails = res.body
      .replace(/^\uFEFF/, '')
      .trim()
      .split('\r\n')
      .slice(1)
      .map((l) => l.split(',')[0]);
    expect(emails).toHaveLength(1205);
    expect(new Set(emails).size).toBe(1205);
  });

  it('refuses another organisation’s audience', async () => {
    const alice = await tenant('Alice');
    const bob = await tenant('Bob');
    const news = await created(alice.api, '/api/audiences', { name: 'News' });
    expect((await bob.api('GET', `/api/contacts/export.csv?audienceId=${news}`)).statusCode).toBe(
      400,
    );
  });
});

describe('review fixes (slice 7)', () => {
  it('accepts files with NUL bytes, failing only the affected rows', async () => {
    const t = await tenant();
    const imp = await uploaded(t, 'email,note\na@example.com,b\u0000c\nd@example.com,ok\n');
    await start(t.api, imp.id, { columns: ['email', null] });
    await runImports();
    expect((await getImport(t.api, imp.id)).counts).toMatchObject({ created: 1, failed: 1 });
  });

  it('lets the first valid occurrence of an address win, across batches and retries', async () => {
    const t = await tenant();
    const seats = await created(t.api, '/api/custom-fields', {
      label: 'Seats',
      key: 'seats',
      type: 'number',
    });
    // Row 2 is invalid, so row 3 (same address) must import; rows 5 and 6
    // repeat addresses imported by earlier batches.
    const csv =
      'email,seats\na@example.com,lots\na@example.com,42\nb@example.com,1\nA@EXAMPLE.COM ,7\nb@example.com,2\n';
    const imp = await uploaded(t, csv);
    await start(t.api, imp.id, { columns: ['email', `field:${seats}`] });
    const [job] = await ctx.jobs.fetch<ContactImportJob>(QUEUES.contactImport.name);
    await processContactImport(ctx.database.db, job!.data, { batchSize: 2 });
    const done = await getImport(t.api, imp.id);
    expect(done.counts).toEqual({ created: 2, updated: 0, unchanged: 0, skipped: 2, failed: 1 });
    expect((await contactByEmail(t.api, 'a@example.com')).attributes).toEqual({ [seats]: 42 });
    const report = (await t.api('GET', `/api/imports/${imp.id}/errors.csv`)).body;
    expect(report).toContain('2,"Seats: enter a plain number');
    expect(report).toContain('5,Duplicate of an earlier row in this file');
    expect(report).toContain('6,Duplicate of an earlier row in this file');
  });

  it('reports real file line numbers when blank lines were skipped', async () => {
    const t = await tenant();
    const imp = await uploaded(t, 'email\na@example.com\n\n\nbad\n');
    await start(t.api, imp.id, { columns: ['email'] });
    await runImports();
    const lines = (await t.api('GET', `/api/imports/${imp.id}/errors.csv`)).body
      .trim()
      .split('\r\n');
    expect(lines[1]).toBe('5,Email address is not valid,bad');
  });

  it('stops between batches when cancelled mid-run', async () => {
    const t = await tenant();
    const imp = await uploaded(
      t,
      `email\n${[1, 2, 3, 4, 5, 6].map((i) => `c${i}@example.com`).join('\n')}\n`,
    );
    await start(t.api, imp.id, { columns: ['email'] });
    // Transactions: claim, plan, batch 1, then the cancel lands before batch 2.
    let calls = 0;
    const cancelling = Object.create(ctx.database.db) as Database;
    cancelling.transaction = (async (fn: never) => {
      calls += 1;
      if (calls === 4) {
        expect((await t.api('POST', `/api/imports/${imp.id}/cancel`)).statusCode).toBe(200);
      }
      return ctx.database.db.transaction(fn);
    }) as Database['transaction'];
    const [job] = await ctx.jobs.fetch<ContactImportJob>(QUEUES.contactImport.name);
    expect(await processContactImport(cancelling, job!.data, { batchSize: 2 })).toEqual({
      status: 'skipped',
      reason: 'cancelled',
    });
    const done = await getImport(t.api, imp.id);
    expect(done).toMatchObject({ status: 'cancelled', processedRows: 2 });
    expect((await t.api('GET', '/api/contacts')).json().items).toHaveLength(2);
  });

  it('refuses to start an expired upload', async () => {
    const t = await tenant();
    const imp = await uploaded(t, 'email\na@example.com\n');
    await ctx.owner.query(
      `update contact_imports set rows_expire_at = now() - interval '1 minute' where id = $1`,
      [imp.id],
    );
    const res = await t.api('POST', `/api/imports/${imp.id}/start`, { columns: ['email'] });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('IMPORT_EXPIRED');
  });

  it('puts the import back when the queue accepts no job', async () => {
    const t = await tenant();
    const imp = await uploaded(t, 'email\na@example.com\n');
    // pg-boss returns null when it queues nothing.
    vi.spyOn(ctx.jobs, 'send').mockResolvedValueOnce(null);
    const res = await t.api('POST', `/api/imports/${imp.id}/start`, { columns: ['email'] });
    expect(res.statusCode).toBe(503);
    expect((await getImport(t.api, imp.id)).status).toBe('uploaded');
  });

  it('fails imports that stopped making progress and lets stale uploads be cancelled', async () => {
    const t = await tenant();
    const imp = await uploaded(t, 'email\na@example.com\n');
    await start(t.api, imp.id, { columns: ['email'] });
    expect(await failStalledImports(ctx.database.db)).toBe(0);
    await ctx.owner.query(
      `update contact_imports set last_activity_at = now() - interval '7 hours' where id = $1`,
      [imp.id],
    );
    expect(await failStalledImports(ctx.database.db)).toBe(1);
    const failed = await getImport(t.api, imp.id);
    expect(failed.status).toBe('failed');
    expect(failed.errorMessage).toMatch(/stopped making progress/);

    const { rows } = await ctx.owner.query(
      `insert into contact_imports (organisation_id, created_by_user_id, file_name, headers, total_rows, created_at)
       values ($1, $2, 'x.csv', '[]', 0, now() - interval '20 minutes'), ($1, $2, 'y.csv', '[]', 0, now())
       returning id`,
      [t.orgId, t.userId],
    );
    expect((await t.api('POST', `/api/imports/${rows[0].id}/cancel`)).statusCode).toBe(200);
    expect((await t.api('POST', `/api/imports/${rows[1].id}/cancel`)).statusCode).toBe(409);
  });
});
