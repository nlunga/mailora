/** Data key rotation (ADR-0034): the worker's reseal job, against the database. */
import { createCipheriv, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { dkimKeyContext } from '../src/delivery/dkim.js';
import { WEBHOOK_SECRET_CONTEXT } from '../src/jobs/automations.js';
import {
  RESEAL_LIMITS,
  SEALED_COLUMNS,
  handleReseal,
  resealReport,
  scheduleReseal,
} from '../src/jobs/reseal.js';
import { DEV_DATA_ENCRYPTION_KEY, createSecretBox } from '../src/lib/secret-box.js';
import { authorizationContext } from '../src/modules/billing/service.js';
import { WEBHOOK_ENDPOINT_CONTEXT } from '../src/modules/webhooks/emit.js';
import { createTestContext, resetDatabase, type TestContext } from './helpers.js';
import { tenant } from './tenant-helpers.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx.close());
beforeEach(async () => resetDatabase(ctx.owner));

const OLD = DEV_DATA_ENCRYPTION_KEY;
const NEW = randomBytes(32).toString('base64');
const oldBox = createSecretBox(OLD);
const rotated = createSecretBox(NEW, [OLD]);
const newOnly = createSecretBox(NEW);

/** A value in the format written before key ids (v1). */
function sealV1(keyBase64: string, plaintext: string, context: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(keyBase64, 'base64'), iv);
  cipher.setAAD(Buffer.from(context, 'utf8'));
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return ['v1', iv, cipher.getAuthTag(), ct]
    .map((p) => (typeof p === 'string' ? p : p.toString('base64url')))
    .join('.');
}

/** One row in each sealed column, sealed under the old key (the DKIM key as v1). */
async function seed(orgId: string) {
  const domainId = randomUUID();
  await ctx.owner.query(
    `insert into sending_domains (id, organisation_id, domain, dkim_selector, dkim_public_key, dkim_private_key_enc)
     values ($1, $2, $3, 'mailora-00000000', 'MIIB', $4)`,
    [
      domainId,
      orgId,
      `${orgId.slice(0, 8)}.example`,
      sealV1(OLD, 'dkim key', dkimKeyContext(orgId, domainId)),
    ],
  );
  const automationId = randomUUID();
  await ctx.owner.query(
    `insert into automations (id, organisation_id, name, status, trigger, graph, webhook_secret_enc)
     values ($1, $2, 'Welcome', 'draft', '{}', '{}', $3)`,
    [automationId, orgId, oldBox.seal('automation secret', WEBHOOK_SECRET_CONTEXT(automationId))],
  );
  const endpointId = randomUUID();
  await ctx.owner.query(
    `insert into webhook_endpoints (id, organisation_id, url, events, secret_enc, status)
     values ($1, $2, 'https://hooks.example.com/x', '{contact.created}', $3, 'active')`,
    [
      endpointId,
      orgId,
      oldBox.seal('endpoint secret', WEBHOOK_ENDPOINT_CONTEXT(orgId, endpointId)),
    ],
  );
  await ctx.owner.query(
    `insert into organisation_subscriptions (organisation_id, plan_key, status, provider, current_period_end, provider_authorization_enc)
     values ($1, 'starter', 'active', 'paystack', now() + interval '20 days', $2)
     on conflict (organisation_id) do update set provider_authorization_enc = excluded.provider_authorization_enc`,
    [orgId, oldBox.seal('AUTH_code', authorizationContext(orgId))],
  );
  return { domainId, automationId, endpointId };
}

async function values(orgId: string) {
  const r = await ctx.owner.query(
    `select (select dkim_private_key_enc from sending_domains where organisation_id = $1) as dkim,
            (select webhook_secret_enc from automations where organisation_id = $1) as automation,
            (select secret_enc from webhook_endpoints where organisation_id = $1) as endpoint,
            (select provider_authorization_enc from organisation_subscriptions where organisation_id = $1) as auth`,
    [orgId],
  );
  return r.rows[0] as { dkim: string; automation: string; endpoint: string; auth: string };
}

describe('reseal (ADR-0034)', () => {
  it('seals every stored secret again under the current key, in every organisation', async () => {
    const a = await tenant(ctx, 'Alice');
    const b = await tenant(ctx, 'Bob');
    const ids = { a: await seed(a.orgId), b: await seed(b.orgId) };

    const outcome = await handleReseal({ db: ctx.database.db, secretBox: rotated });
    expect(outcome).toEqual({ organisations: 2, resealed: 8, unreadable: [], remaining: 0 });

    for (const [t, id] of [
      [a, ids.a],
      [b, ids.b],
    ] as const) {
      const v = await values(t.orgId);
      for (const sealed of Object.values(v))
        expect(sealed.startsWith(rotated.currentPrefix)).toBe(true);
      // The new key alone opens them all, each under its own row's context.
      expect(newOnly.open(v.dkim, dkimKeyContext(t.orgId, id.domainId))).toBe('dkim key');
      expect(newOnly.open(v.automation, WEBHOOK_SECRET_CONTEXT(id.automationId))).toBe(
        'automation secret',
      );
      expect(newOnly.open(v.endpoint, WEBHOOK_ENDPOINT_CONTEXT(t.orgId, id.endpointId))).toBe(
        'endpoint secret',
      );
      expect(newOnly.open(v.auth, authorizationContext(t.orgId))).toBe('AUTH_code');
    }

    // A second run finds nothing to do.
    expect(await handleReseal({ db: ctx.database.db, secretBox: rotated })).toEqual({
      organisations: 0,
      resealed: 0,
      unreadable: [],
      remaining: 0,
    });
  });

  it('seals a DKIM rotation’s next key again too (migration 0054)', async () => {
    const t = await tenant(ctx);
    const { domainId } = await seed(t.orgId);
    // Everything else under the current key: the next key alone is old.
    await handleReseal({ db: ctx.database.db, secretBox: rotated });
    await ctx.owner.query(
      `update sending_domains set dkim_next_selector = 'mailora-0000000a', dkim_next_public_key = 'MIIB',
         dkim_next_private_key_enc = $1, dkim_next_status = 'unchecked', dkim_rotation_requested_at = now()
       where id = $2`,
      [oldBox.seal('next key', dkimKeyContext(t.orgId, domainId)), domainId],
    );
    expect(await handleReseal({ db: ctx.database.db, secretBox: rotated })).toMatchObject({
      organisations: 1,
      resealed: 1,
      remaining: 0,
    });
    const r = await ctx.owner.query(
      `select dkim_next_private_key_enc as v from sending_domains where id = $1`,
      [domainId],
    );
    expect(newOnly.open(r.rows[0].v, dkimKeyContext(t.orgId, domainId))).toBe('next key');
  });

  it('covers every sealed column in the schema', async () => {
    const r = await ctx.owner.query<{ t: string; c: string }>(
      `select table_name as t, column_name as c from information_schema.columns
       where table_schema = 'public' and column_name like '%\\_enc' order by 1, 2`,
    );
    expect(r.rows.map((x) => `${x.t}.${x.c}`)).toEqual(
      SEALED_COLUMNS.map((c) => `${c.table}.${c.column}`).sort(),
    );
  });

  it('names values no key opens, by table and id only, and keeps counting them as remaining', async () => {
    const t = await tenant(ctx);
    const ids = await seed(t.orgId);
    const lost = createSecretBox(randomBytes(32).toString('base64'));
    await ctx.owner.query(`update webhook_endpoints set secret_enc = $1 where id = $2`, [
      lost.seal('endpoint secret', WEBHOOK_ENDPOINT_CONTEXT(t.orgId, ids.endpointId)),
      ids.endpointId,
    ]);
    const outcome = await handleReseal({ db: ctx.database.db, secretBox: rotated });
    expect(outcome).toEqual({
      organisations: 1,
      resealed: 3,
      unreadable: [`webhook_endpoints:${ids.endpointId}`],
      remaining: 1,
    });
    expect(JSON.stringify(outcome)).not.toContain('secret');
  });

  it('leaves a value changed meanwhile alone, and stops when its time is up', async () => {
    const t = await tenant(ctx);
    const ids = await seed(t.orgId);
    // Already under the current key (a user rotated the secret): not touched.
    const fresh = rotated.seal('new secret', WEBHOOK_SECRET_CONTEXT(ids.automationId));
    await ctx.owner.query(`update automations set webhook_secret_enc = $1`, [fresh]);
    expect(await handleReseal({ db: ctx.database.db, secretBox: rotated })).toMatchObject({
      resealed: 3,
    });
    expect((await values(t.orgId)).automation).toBe(fresh);

    // Out of time before the first organisation: nothing is done, all remains.
    const u = await tenant(ctx, 'Late');
    await seed(u.orgId);
    let clock = 0;
    const late = await handleReseal({
      db: ctx.database.db,
      secretBox: rotated,
      now: () => (clock += RESEAL_LIMITS.budgetMs + 1),
    });
    expect(late).toMatchObject({ organisations: 0, resealed: 0, remaining: 1 });
  });

  it('does not overwrite a secret changed while it was being sealed again', async () => {
    const t = await tenant(ctx);
    const ids = await seed(t.orgId);
    // Hold the automation's row, as a user rotating its secret would.
    const user = await ctx.owner.connect();
    try {
      await user.query('begin');
      await user.query(`select 1 from automations where id = $1 for update`, [ids.automationId]);
      const job = handleReseal({ db: ctx.database.db, secretBox: rotated });
      await new Promise((r) => setTimeout(r, 300));
      const fresh = rotated.seal('rotated by the user', WEBHOOK_SECRET_CONTEXT(ids.automationId));
      await user.query(`update automations set webhook_secret_enc = $1 where id = $2`, [
        fresh,
        ids.automationId,
      ]);
      await user.query('commit');
      const outcome = await job;
      expect(outcome).toMatchObject({ resealed: 3, remaining: 0 });
      expect((await values(t.orgId)).automation).toBe(fresh);
    } finally {
      user.release();
    }
  });

  it('gets past unreadable values however many there are', async () => {
    const t = await tenant(ctx);
    await seed(t.orgId);
    const lost = createSecretBox(randomBytes(32).toString('base64'));
    for (let i = 0; i < 2; i += 1) {
      const id = randomUUID();
      await ctx.owner.query(
        `insert into webhook_endpoints (id, organisation_id, url, events, secret_enc, status)
         values ($1, $2, 'https://hooks.example.com/y', '{contact.created}', $3, 'active')`,
        [id, t.orgId, lost.seal('x', WEBHOOK_ENDPOINT_CONTEXT(t.orgId, id))],
      );
    }
    const batch = RESEAL_LIMITS.batch;
    (RESEAL_LIMITS as { batch: number }).batch = 1;
    try {
      const outcome = await handleReseal({ db: ctx.database.db, secretBox: rotated });
      expect(outcome).toMatchObject({ resealed: 4, remaining: 1 });
      expect(outcome.unreadable).toHaveLength(2);
    } finally {
      (RESEAL_LIMITS as { batch: number }).batch = batch;
    }
  }, 20_000);

  it('stops partway through a large organisation when its time is up', async () => {
    const t = await tenant(ctx);
    await seed(t.orgId);
    // Time enough to start the organisation and one batch, then out.
    let calls = 0;
    const now = () => (++calls <= 3 ? 0 : RESEAL_LIMITS.budgetMs + 1);
    const outcome = await handleReseal({ db: ctx.database.db, secretBox: rotated, now });
    expect(outcome).toMatchObject({ organisations: 1, resealed: 1, remaining: 1 });
    // Likewise when the worker is stopping.
    const stopping = new AbortController();
    stopping.abort();
    expect(
      await handleReseal({ db: ctx.database.db, secretBox: rotated, signal: stopping.signal }),
    ).toMatchObject({ organisations: 0, resealed: 0, remaining: 1 });
  });

  it('pages past organisations whose values no key opens, so they cannot hold up the rest', async () => {
    const lost = createSecretBox(randomBytes(32).toString('base64'), [OLD]);
    const orgs = [await tenant(ctx, 'One'), await tenant(ctx, 'Two'), await tenant(ctx, 'Three')];
    const sorted = orgs.map((o) => o.orgId).sort();
    for (const id of sorted) await seed(id);
    // The first two in id order hold a value no configured key opens.
    for (const id of sorted.slice(0, 2)) {
      await ctx.owner.query(
        `update automations set webhook_secret_enc = $1 where organisation_id = $2`,
        [lost.seal('x', 'unrelated'), id],
      );
    }
    const limit = RESEAL_LIMITS.organisations;
    (RESEAL_LIMITS as { organisations: number }).organisations = 1;
    try {
      const outcome = await handleReseal({ db: ctx.database.db, secretBox: rotated });
      expect(outcome).toMatchObject({ organisations: 3, resealed: 10, remaining: 2 });
      expect(outcome.unreadable).toHaveLength(2);
      const last = await values(sorted[2]!);
      for (const sealed of Object.values(last))
        expect(sealed.startsWith(rotated.currentPrefix)).toBe(true);
    } finally {
      (RESEAL_LIMITS as { organisations: number }).organisations = limit;
    }
  }, 20_000);

  it('refuses a prefix that is not a key prefix, so it cannot list every organisation', async () => {
    const t = await tenant(ctx);
    await seed(t.orgId);
    for (const bad of ['x', '', 'v2.', 'v1.', `${rotated.currentPrefix}x`]) {
      await expect(
        ctx.database.pool.query(`select app_organisations_with_old_seals($1)`, [bad]),
      ).rejects.toThrow(/invalid key prefix/);
    }
  });

  it('lists organisations by id only, and the app role cannot read another tenant’s values', async () => {
    const t = await tenant(ctx);
    await seed(t.orgId);
    const listed = await ctx.database.pool.query(
      `select app_organisations_with_old_seals($1) as id`,
      [rotated.currentPrefix],
    );
    expect(listed.rows).toEqual([{ id: t.orgId }]);
    // Without a tenant context, RLS shows the app role no sealed rows.
    const direct = await ctx.database.pool.query(
      `select count(*)::int as n from webhook_endpoints`,
    );
    expect(direct.rows[0].n).toBe(0);
  });
});

describe('reseal reporting and scheduling (ADR-0034)', () => {
  const base = { organisations: 1, resealed: 2, unreadable: [] as string[], remaining: 0 };

  it('says the previous key can go only when nothing remains and nothing was unreadable', () => {
    expect(resealReport(base)).toMatchObject({
      level: 'info',
      message: expect.stringMatching(/can be removed/),
    });
    expect(resealReport({ ...base, remaining: 3 })).toMatchObject({
      level: 'info',
      message: expect.not.stringMatching(/can be removed/),
    });
    const bad = resealReport({ ...base, unreadable: ['webhook_endpoints:1'], remaining: 0 });
    expect(bad.level).toBe('error');
    expect(bad.message).not.toMatch(/can be removed/);
    // At most 20 ids in a log line, with the full count beside them.
    const many = resealReport({
      ...base,
      unreadable: Array.from({ length: 30 }, (_, i) => `t:${i}`),
    });
    expect(many.fields.unreadable).toHaveLength(20);
    expect(many.fields.unreadableCount).toBe(30);
  });

  it('runs at start and hourly only while a previous key is set, one start job however many workers', async () => {
    const calls: unknown[][] = [];
    const boss = {
      schedule: async (...a: unknown[]) => calls.push(['schedule', ...a]),
      unschedule: async (...a: unknown[]) => calls.push(['unschedule', ...a]),
      send: async (...a: unknown[]) => calls.push(['send', ...a]),
    };
    await scheduleReseal(boss, { hasPreviousKeys: true }, 'maintenance.reseal', '41 * * * *');
    expect(calls).toEqual([
      ['schedule', 'maintenance.reseal', '41 * * * *'],
      ['send', 'maintenance.reseal', {}, { singletonKey: 'start', singletonSeconds: 600 }],
    ]);
    calls.length = 0;
    await scheduleReseal(boss, { hasPreviousKeys: false }, 'maintenance.reseal', '41 * * * *');
    expect(calls).toEqual([['unschedule', 'maintenance.reseal']]);
  });
});
