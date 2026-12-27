import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ExportSummary } from '@mailora/shared';
import { QUEUES, type DataExportJob, type JobSender } from '../src/jobs/queue.js';
import type { DiskExportStore } from '../src/lib/storage/exports.js';
import { buildExport, expireExports } from '../src/modules/exports/service.js';
import { campaignFixtures } from './campaign-fixtures.js';
import {
  MemoryMailer,
  createTestContext,
  deliverQueuedEmails,
  resetDatabase,
  type TestContext,
} from './helpers.js';
import { memberWithRole, tenant, type Tenant } from './tenant-helpers.js';

/** Background exports (slice B, ADR-0025). */
let ctx: TestContext;
const fx = campaignFixtures(() => ctx);
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx.close());
beforeEach(async () => {
  await resetDatabase(ctx.owner);
  await rm(store().root, { recursive: true, force: true });
});

const store = () => ctx.app.exportStore as DiskExportStore;
const deps = () => ({
  db: ctx.database.db,
  store: ctx.app.exportStore,
  jobs: ctx.jobs as unknown as JobSender,
});

/** Run every queued export job, as the worker would. */
async function runQueued(): Promise<number> {
  let n = 0;
  for (;;) {
    const jobs = await ctx.jobs.fetch<DataExportJob>(QUEUES.dataExport.name, { batchSize: 10 });
    if (jobs.length === 0) return n;
    for (const job of jobs) {
      await buildExport(deps(), job.data);
      await ctx.jobs.complete(QUEUES.dataExport.name, job.id);
      n += 1;
    }
  }
}

const ask = async (t: { api: Tenant['api'] }, body: object) => {
  const res = await t.api('POST', '/api/exports', body);
  return res;
};
const list = async (t: { api: Tenant['api'] }) =>
  (await t.api('GET', '/api/exports')).json<{ items: ExportSummary[] }>().items;
const download = (t: { api: Tenant['api'] }, id: string) =>
  t.api('GET', `/api/exports/${id}/download`);

async function files(): Promise<string[]> {
  const out: string[] = [];
  for (const shard of await readdir(store().root).catch(() => [] as string[])) {
    if (shard === '.work') continue;
    for (const f of await readdir(path.join(store().root, shard))) out.push(`${shard}/${f}`);
  }
  return out;
}

describe('background exports', () => {
  it('builds a contacts file in the worker, emails its owner, and lets only them download it', async () => {
    const t = await tenant(ctx);
    for (const [email, firstName] of [
      ['ann@example.com', 'Ann'],
      ['bob@example.com', 'Bob'],
      ['cat@example.com', '=HYPERLINK("x")'],
    ]) {
      const made = await t.api('POST', '/api/contacts', { email, firstName });
      expect(made.statusCode, made.body).toBe(201);
    }
    const res = await ask(t, { kind: 'contacts' });
    expect(res.statusCode, res.body).toBe(202);
    const asked = res.json<ExportSummary>();
    expect(asked).toMatchObject({
      status: 'queued',
      description: 'All contacts',
      label: 'Contacts',
    });
    expect(asked.fileName).toMatch(/^contacts-\d{4}-\d{2}-\d{2}\.csv$/);

    expect(await runQueued()).toBe(1);
    // Built on the exports volume (not the container's small /tmp), and tidied up.
    expect(await readdir(store().workDir)).toEqual([]);
    const [ready] = await list(t);
    expect(ready).toMatchObject({ id: asked.id, status: 'ready', rows: 3 });
    expect(ready!.bytes).toBeGreaterThan(0);
    expect(new Date(ready!.expiresAt!).getTime() - Date.now()).toBeGreaterThan(6.9 * 86_400_000);

    const file = await download(t, asked.id);
    expect(file.statusCode).toBe(200);
    expect(file.headers['content-type']).toContain('text/csv');
    expect(file.headers['cache-control']).toBe('no-store');
    expect(file.headers['content-disposition']).toBe(`attachment; filename="${asked.fileName}"`);
    expect(file.body.startsWith('\uFEFFemail,')).toBe(true);
    expect(file.body).toContain('ann@example.com');
    // Cells that a spreadsheet would run as a formula are neutralised.
    expect(file.body).toContain(`"'=HYPERLINK(""x"")"`);

    // The file is private: 0600 in a 0700 directory.
    const [key] = await files();
    const { stat } = await import('node:fs/promises');
    expect((await stat(path.join(store().root, key!))).mode & 0o777).toBe(0o600);
    expect((await stat(path.dirname(path.join(store().root, key!)))).mode & 0o777).toBe(0o700);

    // Its owner is told by email, with a link to the page and none of the data.
    const mailer = new MemoryMailer();
    await deliverQueuedEmails(ctx, mailer);
    const email = mailer.to(t.email).find((m) => m.subject.includes('export'));
    expect(email!.subject).toBe('Your contacts export is ready');
    expect(email!.text).toContain('/app/exports');
    expect(email!.text).not.toContain('ann@example.com');

    const actions = (
      await ctx.owner.query<{ action: string; metadata: Record<string, unknown> }>(
        'select action, metadata from audit_logs where organisation_id = $1 order by id',
        [t.orgId],
      )
    ).rows;
    // Asked for, then downloaded: "asked for" is not "exported", which the file may never be.
    expect(actions.map((a) => a.action)).toEqual(
      expect.arrayContaining(['contacts.export_requested', 'export.downloaded']),
    );
    expect(actions.some((a) => a.action === 'contacts.exported')).toBe(false);
    // Both appear under the log's "Exports" category.
    const listed = (await t.api('GET', '/api/organisation/audit?category=exports')).json<{
      items: { action: string }[];
    }>().items;
    expect(listed.map((a) => a.action).sort()).toEqual([
      'contacts.export_requested',
      'export.downloaded',
    ]);
  });

  it("keeps each export its requester's: colleagues and other organisations see nothing", async () => {
    const { owner, api: colleague } = await memberWithRole(ctx, 'admin');
    const asked = (await ask(owner, { kind: 'contacts' })).json<ExportSummary>();
    await runQueued();
    expect(await list({ api: colleague })).toEqual([]);
    expect((await download({ api: colleague }, asked.id)).statusCode).toBe(404);
    expect((await colleague('DELETE', `/api/exports/${asked.id}`)).statusCode).toBe(404);
    const other = await tenant(ctx, 'Other');
    expect((await download(other, asked.id)).statusCode).toBe(404);
    expect((await list(owner)).map((e) => e.id)).toEqual([asked.id]);
    // The database agrees, not only the routes: the policy matches organisation and person.
    const seen = await ctx.database.pool.connect();
    try {
      await seen.query('begin');
      await seen.query(`select set_config('app.org_id', $1, true)`, [owner.orgId]);
      await seen.query(`select set_config('app.user_id', gen_random_uuid()::text, true)`);
      expect((await seen.query('select id from data_exports')).rows).toEqual([]);
      await seen.query('rollback');
    } finally {
      seen.release();
    }
  });

  it('needs the permission for what it holds, when asked, when built and when downloaded', async () => {
    const { owner, api: analyst } = await memberWithRole(ctx, 'analyst');
    expect((await analyst('POST', '/api/exports', { kind: 'audit' })).statusCode).toBe(403);
    const readOnly = await memberWithRole(ctx, 'read_only');
    expect((await readOnly.api('POST', '/api/exports', { kind: 'contacts' })).statusCode).toBe(403);

    // Asked for, then the role changes before it is built: it fails, in words.
    const first = (
      await analyst('POST', '/api/exports', { kind: 'contacts' })
    ).json<ExportSummary>();
    const analystId = (
      await ctx.owner.query<{ user_id: string }>(
        `select user_id from memberships where organisation_id = $1 and role = 'analyst'`,
        [owner.orgId],
      )
    ).rows[0]!.user_id;
    await ctx.owner.query(`update memberships set role = 'read_only' where user_id = $1`, [
      analystId,
    ]);
    await runQueued();
    const failed = (await analyst('GET', '/api/exports')).json<{ items: ExportSummary[] }>()
      .items[0]!;
    expect(failed).toMatchObject({ id: first.id, status: 'failed' });
    expect(failed.error).toMatch(/permission/i);
    expect(await files()).toEqual([]);

    // Built, then the role changes: no download.
    await ctx.owner.query(`update memberships set role = 'analyst' where user_id = $1`, [
      analystId,
    ]);
    const second = (
      await analyst('POST', '/api/exports', { kind: 'contacts' })
    ).json<ExportSummary>();
    await runQueued();
    expect((await download({ api: analyst }, second.id)).statusCode).toBe(200);
    await ctx.owner.query(`update memberships set role = 'read_only' where user_id = $1`, [
      analystId,
    ]);
    expect((await download({ api: analyst }, second.id)).statusCode).toBe(403);
  });

  it('refuses what names something not in the organisation, and limits waiting exports', async () => {
    const t = await tenant(ctx);
    const other = await tenant(ctx, 'Other');
    const theirs = (await other.api('POST', '/api/audiences', { name: 'Theirs' })).json<{
      id: string;
    }>();
    const foreign = await ask(t, { kind: 'contacts', filters: { audienceId: theirs.id } });
    expect(foreign.statusCode).toBeGreaterThanOrEqual(400);
    expect(foreign.statusCode).toBeLessThan(500);
    const campaign = await ask(t, {
      kind: 'campaign_activity',
      campaignId: '11111111-1111-4111-8111-111111111111',
    });
    expect(campaign.statusCode).toBe(404);
    expect((await ask(t, { kind: 'contacts', filters: { nope: 1 } })).statusCode).toBe(400);
    expect((await ask(t, { kind: 'everything' })).statusCode).toBe(400);

    for (let i = 0; i < 3; i += 1)
      expect((await ask(t, { kind: 'contacts' })).statusCode).toBe(202);
    const fourth = await ask(t, { kind: 'contacts' });
    expect(fourth.statusCode).toBe(429);
    expect(fourth.json<{ error: { code: string } }>().error.code).toBe('TOO_MANY_EXPORTS');
    await runQueued();
    expect((await ask(t, { kind: 'contacts' })).statusCode).toBe(202);
  });

  it('exports campaign recipient activity and the audit log, without staff details', async () => {
    const t = await tenant(ctx);
    const s = await fx.seeded(t);
    const campaign = await fx.readyCampaign(t, s);
    await ctx.owner.query(
      `insert into audit_logs (organisation_id, actor_user_id, action, metadata, ip_address, is_platform_action)
       values ($1, $2, 'admin.organisation_viewed', '{"reason":"Internal note"}', '203.0.113.9', true)`,
      [t.orgId, t.userId],
    );
    const activity = (
      await ask(t, { kind: 'campaign_activity', campaignId: campaign })
    ).json<ExportSummary>();
    const audit = (await ask(t, { kind: 'audit', filters: {} })).json<ExportSummary>();
    expect(audit.description).toBe('The whole audit log');
    await runQueued();
    const a = await download(t, activity.id);
    expect(a.statusCode).toBe(200);
    expect(a.body.startsWith('\uFEFFemail,status,')).toBe(true);
    const log = await download(t, audit.id);
    expect(log.statusCode).toBe(200);
    expect(log.body).toContain('Mailora staff');
    expect(log.body).toContain('Organisation viewed by Mailora staff');
    expect(log.body).not.toContain('Internal note');
    expect(log.body).not.toContain('203.0.113.9');
  });

  it('expires files after their time, deletes removed ones, and sweeps strays', async () => {
    const t = await tenant(ctx);
    const first = (await ask(t, { kind: 'contacts' })).json<ExportSummary>();
    const second = (await ask(t, { kind: 'contacts' })).json<ExportSummary>();
    // Not built yet: nothing to download.
    const early = await download(t, first.id);
    expect(early.statusCode).toBe(409);
    expect(early.json<{ error: { code: string } }>().error.code).toBe('EXPORT_NOT_READY');
    await runQueued();
    expect(await files()).toHaveLength(2);

    // Removed by its owner: the row and the file go.
    expect((await t.api('DELETE', `/api/exports/${second.id}`)).statusCode).toBe(204);
    expect(await files()).toHaveLength(1);

    // Past its time but not yet swept: already refused.
    await ctx.owner.query(
      `update data_exports set expires_at = now() - interval '1 minute' where id = $1`,
      [first.id],
    );
    expect((await download(t, first.id)).statusCode).toBe(410);
    // Swept: expired, its file deleted, no longer downloadable.
    const outcome = await expireExports(ctx.database.db, ctx.app.exportStore);
    expect(outcome.expired).toBe(1);
    expect(await files()).toEqual([]);
    expect((await list(t))[0]).toMatchObject({ id: first.id, status: 'expired', expiresAt: null });
    expect((await download(t, first.id)).statusCode).toBe(409);

    // A file no row explains, older than the keeping period, is deleted.
    const stray = 'zz/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.csv';
    const { mkdir, writeFile, utimes } = await import('node:fs/promises');
    await mkdir(path.join(store().root, 'zz'), { recursive: true });
    await writeFile(path.join(store().root, stray), 'x');
    const old = new Date(Date.now() - 9 * 86_400_000);
    await utimes(path.join(store().root, stray), old, old);
    // So is the work folder of a build that crashed, but not one in progress.
    const crashed = path.join(store().workDir, 'build-crashed');
    const current = path.join(store().workDir, 'build-current');
    await mkdir(crashed, { recursive: true });
    await mkdir(current, { recursive: true });
    await utimes(crashed, old, old);
    expect((await expireExports(ctx.database.db, ctx.app.exportStore)).strays).toBe(1);
    expect(await files()).toEqual([]);
    expect(await readdir(store().workDir)).toEqual(['build-current']);

    // Failed and expired exports leave the list after 30 days.
    await ctx.owner.query(`update data_exports set created_at = now() - interval '31 days'`);
    expect((await expireExports(ctx.database.db, ctx.app.exportStore)).purged).toBe(1);
  });

  it('keeps nothing for an export removed while it was being built', async () => {
    const t = await tenant(ctx);
    const asked = (await ask(t, { kind: 'contacts' })).json<ExportSummary>();
    const [job] = await ctx.jobs.fetch<DataExportJob>(QUEUES.dataExport.name, { batchSize: 1 });
    // Its owner removes it after the build has claimed it.
    const slow = {
      ...deps(),
      store: {
        ...ctx.app.exportStore,
        kind: 'disk' as const,
        open: ctx.app.exportStore.open.bind(ctx.app.exportStore),
        list: ctx.app.exportStore.list.bind(ctx.app.exportStore),
        delete: ctx.app.exportStore.delete.bind(ctx.app.exportStore),
        put: async (key: string, file: string, bytes: number) => {
          await ctx.app.exportStore.put(key, file, bytes);
          expect((await t.api('DELETE', `/api/exports/${asked.id}`)).statusCode).toBe(204);
        },
      },
    };
    expect(await buildExport(slow, job!.data)).toMatchObject({ status: 'skipped' });
    expect(await files()).toEqual([]);
  });
});

describe('background exports: limits, stops and leftovers (review of slice B)', () => {
  const state = async (id: string) =>
    (
      await ctx.owner.query<{
        status: string;
        error: string | null;
        params: Record<string, unknown>;
      }>('select status, error, params from data_exports where id = $1', [id])
    ).rows[0]!;
  const oneJob = async () => {
    const [job] = await ctx.jobs.fetch<DataExportJob>(QUEUES.dataExport.name, { batchSize: 1 });
    return job!.data;
  };
  /** 2,001 audit entries: an audit export of three pages. */
  const twoPages = (orgId: string) =>
    ctx.owner.query(
      `insert into audit_logs (organisation_id, action) select $1, 'contact.created' from generate_series(1, 2001)`,
      [orgId],
    );

  it('fails for a locked account, a suspended organisation or a missing two-factor sign-in', async () => {
    const changes = [
      (t: Tenant) =>
        ctx.owner.query('update users set locked_at = now() where id = $1', [t.userId]),
      (t: Tenant) =>
        ctx.owner.query(`update organisations set status = 'suspended' where id = $1`, [t.orgId]),
      (t: Tenant) =>
        ctx.owner.query('update organisations set require_mfa = true where id = $1', [t.orgId]),
    ];
    for (const [i, change] of changes.entries()) {
      const t = await tenant(ctx, `Stop${i}`);
      const asked = (await ask(t, { kind: 'contacts' })).json<ExportSummary>();
      await change(t);
      await runQueued();
      expect((await state(asked.id)).status, String(i)).toBe('failed');
    }
    expect(await files()).toEqual([]);
  });

  it('checks the person again on every page, and stops when removed, interrupted or run twice', async () => {
    const t = await tenant(ctx);
    await twoPages(t.orgId);

    // Demoted between pages: failed in words, no file.
    const demoted = (await ask(t, { kind: 'audit' })).json<ExportSummary>();
    let pages = 0;
    const outcome = await buildExport(
      {
        ...deps(),
        beforePage: async () => {
          pages += 1;
          if (pages === 2) {
            await ctx.owner.query(`update memberships set role = 'analyst' where user_id = $1`, [
              t.userId,
            ]);
          }
        },
      },
      await oneJob(),
    );
    expect(pages).toBe(2);
    expect(outcome.status).toBe('failed');
    expect((await state(demoted.id)).error).toMatch(/permission/i);
    await ctx.owner.query(`update memberships set role = 'owner' where user_id = $1`, [t.userId]);

    // Removed between pages: stops there.
    const removed = (await ask(t, { kind: 'audit' })).json<ExportSummary>();
    pages = 0;
    const job = await oneJob();
    expect(
      await buildExport(
        {
          ...deps(),
          beforePage: async () => {
            pages += 1;
            if (pages === 2) await t.api('DELETE', `/api/exports/${removed.id}`);
          },
        },
        job,
      ),
    ).toMatchObject({ status: 'skipped' });
    // Stopped at the page where it was found gone, not after reading them all.
    expect(pages).toBe(2);
    // Its job again (pg-boss can run one twice): nothing to do.
    expect(await buildExport(deps(), job)).toMatchObject({
      status: 'skipped',
      reason: 'not waiting',
    });
    // Nor for one already built: it is not built again, and keeps its file.
    const built = (await ask(t, { kind: 'contacts' })).json<ExportSummary>();
    const builtJob = await oneJob();
    await buildExport(deps(), builtJob);
    expect(await buildExport(deps(), builtJob)).toMatchObject({ status: 'skipped' });
    expect((await state(built.id)).status).toBe('ready');
    expect(await files()).toHaveLength(1);
    await t.api('DELETE', `/api/exports/${built.id}`);

    // The queue aborts it (its hour is up, or the worker stops): failed, ask again.
    const stopped = (await ask(t, { kind: 'audit' })).json<ExportSummary>();
    const abort = new AbortController();
    pages = 0;
    await buildExport(
      {
        ...deps(),
        signal: abort.signal,
        beforePage: async () => {
          pages += 1;
          if (pages === 2) abort.abort();
        },
      },
      await oneJob(),
    );
    expect(await state(stopped.id)).toMatchObject({ status: 'failed' });
    expect((await state(stopped.id)).error).toMatch(/stopped before it finished/);
    expect(await files()).toEqual([]);
    expect(await readdir(store().workDir)).toEqual([]);
  });

  it('fails in words when too large, out of space, or unable to write, and never stays running', async () => {
    const t = await tenant(ctx);
    const big = (await ask(t, { kind: 'contacts' })).json<ExportSummary>();
    await buildExport({ ...deps(), maxBytes: 10 }, await oneJob());
    expect((await state(big.id)).error).toMatch(/larger than/);

    const full = (await ask(t, { kind: 'contacts' })).json<ExportSummary>();
    await buildExport({ ...deps(), minFreeBytes: Number.MAX_SAFE_INTEGER }, await oneJob());
    expect((await state(full.id)).error).toMatch(/not enough storage space/);

    // The work folder cannot be made: the build fails (and is reported), the worker lives on.
    const broken = (await ask(t, { kind: 'contacts' })).json<ExportSummary>();
    const unwritable = Object.assign(Object.create(ctx.app.exportStore), {
      workDir: '/dev/null/exports',
    }) as typeof ctx.app.exportStore;
    await expect(buildExport({ ...deps(), store: unwritable }, await oneJob())).rejects.toThrow();
    expect(await state(broken.id)).toMatchObject({
      status: 'failed',
      error: 'Something went wrong building this export. Try again.',
    });

    // Storing fails after the file is written: failed, and nothing is left.
    const lost = (await ask(t, { kind: 'contacts' })).json<ExportSummary>();
    const failing = Object.assign(Object.create(ctx.app.exportStore), {
      put: async () => {
        throw new Error('bucket unreachable');
      },
    }) as typeof ctx.app.exportStore;
    await expect(buildExport({ ...deps(), store: failing }, await oneJob())).rejects.toThrow(
      'bucket unreachable',
    );
    expect((await state(lost.id)).status).toBe('failed');
    expect(await files()).toEqual([]);
    expect(await readdir(store().workDir)).toEqual([]);
  });

  it('keeps no search text once built, and limits exports asked for at once and kept', async () => {
    const t = await tenant(ctx);
    const searched = (
      await ask(t, {
        kind: 'contacts',
        filters: { search: 'ann@example.com', state: 'subscribed' },
      })
    ).json<ExportSummary>();
    await runQueued();
    const after = await state(searched.id);
    expect(JSON.stringify(after.params)).not.toContain('ann@example.com');
    expect(after.params).toMatchObject({ filters: { state: 'subscribed' }, searched: true });
    expect((await list(t))[0]!.description).toBe('Contacts: subscribed, a search');

    // Six at once: the lock lets exactly three through.
    const answers = await Promise.all(
      Array.from({ length: 6 }, () => ask(t, { kind: 'contacts' })),
    );
    expect(answers.map((a) => a.statusCode).sort()).toEqual([202, 202, 202, 429, 429, 429]);
    await runQueued();
    // At most ten kept: waiting, being built or ready (six more made directly, as
    // asking is limited to ten a minute).
    await ctx.owner.query(
      `insert into data_exports (organisation_id, requested_by, kind, params, status, file_name, storage_key, expires_at)
       select $1, $2, 'contacts', '{}', 'ready', 'contacts-x.csv', 'kk/' || lpad(g::text, 32, 'A') || '.csv', now() + interval '1 day'
       from generate_series(1, 6) g`,
      [t.orgId, t.userId],
    );
    const eleventh = await ask(t, { kind: 'contacts' });
    expect(eleventh.statusCode).toBe(429);
    expect(eleventh.json<{ error: { message: string } }>().error.message).toMatch(/Remove some/);
  });

  it("lets nobody else change or delete someone's export, even with the database", async () => {
    const t = await tenant(ctx);
    const asked = (await ask(t, { kind: 'contacts' })).json<ExportSummary>();
    const client = await ctx.database.pool.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('app.org_id', $1, true)`, [t.orgId]);
      await client.query(`select set_config('app.user_id', gen_random_uuid()::text, true)`);
      expect((await client.query(`update data_exports set status = 'failed'`)).rowCount).toBe(0);
      expect((await client.query('delete from data_exports')).rowCount).toBe(0);
      await client.query('rollback');
    } finally {
      client.release();
    }
    expect((await state(asked.id)).status).toBe('queued');
  });

  it('fails builds cut off by a crash, keeps a file until eight days, and audits only real downloads', async () => {
    const t = await tenant(ctx);
    const a = (await ask(t, { kind: 'contacts' })).json<ExportSummary>();
    const b = (await ask(t, { kind: 'contacts' })).json<ExportSummary>();
    const c = (await ask(t, { kind: 'contacts' })).json<ExportSummary>();
    await ctx.owner.query(
      `update data_exports set status = 'running', started_at = now() - interval '2 hours' where id = $1`,
      [a.id],
    );
    await ctx.owner.query(
      `update data_exports set status = 'running', started_at = now() - interval '30 minutes' where id = $1`,
      [b.id],
    );
    await ctx.owner.query(
      `update data_exports set created_at = now() - interval '2 days' where id = $1`,
      [c.id],
    );
    await expireExports(ctx.database.db, ctx.app.exportStore);
    expect((await state(a.id)).status).toBe('failed');
    expect((await state(b.id)).status).toBe('running');
    expect((await state(c.id)).status).toBe('failed');

    // A file seven and a half days old is still in its time.
    const { mkdir, writeFile, utimes } = await import('node:fs/promises');
    const recent = path.join(store().root, 'yy', 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB.csv');
    await mkdir(path.dirname(recent), { recursive: true });
    await writeFile(recent, 'x');
    const old = new Date(Date.now() - 7.5 * 86_400_000);
    await utimes(recent, old, old);
    expect((await expireExports(ctx.database.db, ctx.app.exportStore)).strays).toBe(0);
    await rm(recent);

    // Its file gone (a failed store, a sweep): 410, and no download recorded.
    await ctx.owner.query(`delete from data_exports where id in ($1, $2, $3)`, [a.id, b.id, c.id]);
    const ready = (await ask(t, { kind: 'contacts' })).json<ExportSummary>();
    await runQueued();
    for (const key of await files()) await rm(path.join(store().root, key));
    expect((await download(t, ready.id)).statusCode).toBe(410);
    const downloads = await ctx.owner.query(
      `select 1 from audit_logs where organisation_id = $1 and action = 'export.downloaded'`,
      [t.orgId],
    );
    expect(downloads.rowCount).toBe(0);
  });
});
