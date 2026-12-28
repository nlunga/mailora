/** Forms and landing pages (slice 17, ADR-0014). */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import {
  FORM_LIMITS,
  FORM_TEMPLATES,
  type FormDetail,
  type FormInput,
  type FormStats,
  type FormSummary,
  type PublicForm,
  type PublicSubmitResult,
} from '@mailora/shared';
import { purgeOldFormConfirmations } from '../src/jobs/session-cleanup.js';
import { withTenant } from '../src/db/tenant.js';
import { signFormToken } from '../src/modules/forms/form-token.js';
import { clientKey } from '../src/lib/client-key.js';
import {
  MemoryMailer,
  ORIGIN,
  createTestContext,
  deliverQueuedEmails,
  resetDatabase,
  type TestContext,
} from './helpers.js';
import { memberWithRole, tenant, type Tenant } from './tenant-helpers.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx.close());
beforeEach(async () => resetDatabase(ctx.owner));

// Each public request comes from its own address, so the per-IP limits do
// not throttle the suite; the rate-limit test uses one address on purpose.
let ipCounter = 0;
const nextIp = () => {
  ipCounter += 1;
  return `198.51.${Math.floor(ipCounter / 250) % 250}.${(ipCounter % 250) + 1}`;
};

// ---- Helpers ----------------------------------------------------------------

async function created(t: Tenant, url: string, body: Record<string, unknown>) {
  const res = await t.api('POST', url, body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json<{ id: string }>().id;
}

function newsletterInput(audienceId: string | null, extra: Partial<FormInput> = {}): FormInput {
  const t = FORM_TEMPLATES.find((x) => x.key === 'newsletter')!;
  return { name: 'Newsletter sign-up', audienceId, tagIds: [], ...t.build(), ...extra };
}

let audienceCounter = 0;
async function setup(t: Tenant, opts: { doubleOptIn?: boolean; extra?: Partial<FormInput> } = {}) {
  audienceCounter += 1;
  const audienceId = await created(t, '/api/audiences', {
    name: `Newsletter ${audienceCounter}`,
    doubleOptIn: opts.doubleOptIn ?? true,
  });
  const formId = await created(t, '/api/forms', newsletterInput(audienceId, opts.extra));
  const pub = await t.api('POST', `/api/forms/${formId}/publish`);
  expect(pub.statusCode, pub.body).toBe(200);
  const form = pub.json<FormDetail>();
  return { audienceId, formId, publicId: form.publicId, form };
}

/** A token issued long enough ago to pass the minimum fill time. */
const token = (publicId: string, ageMs = 5_000) =>
  signFormToken(ctx.app.config.UNSUBSCRIBE_SECRET, publicId, Date.now() - ageMs);

function submit(
  publicId: string,
  body: Record<string, unknown>,
  opts: { ip?: string; origin?: string; withToken?: boolean } = {},
) {
  return ctx.app.inject({
    method: 'POST',
    url: `/api/f/${publicId}`,
    remoteAddress: opts.ip ?? nextIp(),
    headers: opts.origin ? { origin: opts.origin } : {},
    payload: opts.withToken === false ? body : { mlr_token: token(publicId), ...body },
  });
}

async function submitted(publicId: string, body: Record<string, unknown>) {
  const res = await submit(publicId, body);
  expect(res.statusCode, res.body).toBe(200);
  return res.json<PublicSubmitResult>();
}

async function membership(contactEmail: string) {
  const { rows } = await ctx.owner.query<{ status: string }>(
    `select m.status from audience_memberships m join contacts c on c.id = m.contact_id
     where c.email = $1`,
    [contactEmail],
  );
  return rows[0]?.status ?? null;
}

/**
 * Deliver queued platform email and return only the form confirmations
 * (registering a tenant also queues a verification email).
 */
async function confirmationsSent(mailer = new MemoryMailer()) {
  await deliverQueuedEmails(ctx, mailer);
  return mailer.sent.filter((m) => m.subject.startsWith('Confirm your subscription'));
}

/** The token in the newest confirmation email to `address`. */
function confirmationToken(mailer: MemoryMailer, address: string): string {
  const match = mailer.last(address).text.match(/\/f\/confirm\/([A-Za-z0-9_%-]+)/);
  if (!match?.[1]) throw new Error('No confirmation link');
  return decodeURIComponent(match[1]);
}

const confirmPage = (method: 'GET' | 'POST', tok: string) =>
  ctx.app.inject({ method, url: `/f/confirm/${tok}`, remoteAddress: nextIp() });

// ---- Team API -----------------------------------------------------------------

describe('forms API', () => {
  it('creates, lists, saves with a revision check, publishes and deletes', async () => {
    const t = await tenant(ctx);
    const audienceId = await created(t, '/api/audiences', { name: 'News' });
    const id = await created(t, '/api/forms', newsletterInput(null));

    const list = (await t.api('GET', '/api/forms')).json<FormSummary[]>();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id, status: 'draft', views: 0, submissions: 0 });
    expect(list[0]!.publicId).toMatch(/^[A-Za-z0-9]{16}$/);

    // Publishing needs an audience.
    const early = await t.api('POST', `/api/forms/${id}/publish`);
    expect(early.statusCode).toBe(400);
    expect(early.json().error.fieldErrors.audienceId).toBeDefined();

    const d = (await t.api('GET', `/api/forms/${id}`)).json<FormDetail>();
    const put = await t.api('PUT', `/api/forms/${id}`, {
      revision: d.revision,
      form: { ...newsletterInput(audienceId), name: 'Renamed' },
    });
    expect(put.statusCode, put.body).toBe(200);
    expect(put.json<FormDetail>()).toMatchObject({ name: 'Renamed', revision: d.revision + 1 });

    const stale = await t.api('PUT', `/api/forms/${id}`, {
      revision: d.revision,
      form: newsletterInput(audienceId),
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('REVISION_CONFLICT');

    const pub = await t.api('POST', `/api/forms/${id}/publish`);
    expect(pub.json<FormDetail>().status).toBe('published');

    // A live form cannot lose its audience.
    const fresh = (await t.api('GET', `/api/forms/${id}`)).json<FormDetail>();
    const noAudience = await t.api('PUT', `/api/forms/${id}`, {
      revision: fresh.revision,
      form: newsletterInput(null),
    });
    expect(noAudience.statusCode).toBe(400);

    expect((await t.api('POST', `/api/forms/${id}/unpublish`)).json<FormDetail>().status).toBe(
      'draft',
    );
    expect((await t.api('DELETE', `/api/forms/${id}`)).statusCode).toBe(204);
    expect((await t.api('GET', `/api/forms/${id}`)).statusCode).toBe(404);

    const audit = await ctx.owner.query<{ action: string; metadata: { fields?: string[] } }>(
      `select action, metadata from audit_logs where target_type = 'form' order by created_at`,
    );
    // Saves are audited with the names of the fields that changed (AUD-218).
    expect(audit.rows.find((r) => r.action === 'form.updated')?.metadata.fields).toEqual([
      'name',
      'audienceId',
    ]);
    expect(audit.rows.map((r) => r.action)).toEqual([
      'form.created',
      'form.updated',
      'form.published',
      'form.unpublished',
      'form.deleted',
    ]);
  });

  it("refuses another organisation's audience, tags and fields, and hides its forms", async () => {
    const alice = await tenant(ctx, 'Alice');
    const bob = await tenant(ctx, 'Bob');
    const bobAudience = await created(bob, '/api/audiences', { name: 'Bob list' });
    const bobTag = await created(bob, '/api/tags', { name: 'Bob tag' });
    const bobField = await created(bob, '/api/custom-fields', {
      label: 'Company',
      key: 'company',
      type: 'text',
    });

    const res = await alice.api('POST', '/api/forms', {
      ...newsletterInput(bobAudience),
      tagIds: [bobTag],
      fields: [
        { key: 'email', label: 'Email' },
        { key: bobField, label: 'Company' },
      ],
    });
    expect(res.statusCode).toBe(400);
    expect(Object.keys(res.json().error.fieldErrors).sort()).toEqual(
      ['audienceId', 'fields', 'tagIds'].sort(),
    );

    const bobForm = await created(bob, '/api/forms', newsletterInput(bobAudience));
    expect((await alice.api('GET', `/api/forms/${bobForm}`)).statusCode).toBe(404);
    expect((await alice.api('DELETE', `/api/forms/${bobForm}`)).statusCode).toBe(404);
    expect((await alice.api('GET', '/api/forms')).json()).toEqual([]);
  });

  it('lets read-only members look but not change', async () => {
    const { owner, api } = await memberWithRole(ctx, 'read_only');
    const id = await created(owner, '/api/forms', newsletterInput(null));
    expect((await api('GET', `/api/forms/${id}`)).statusCode).toBe(200);
    expect((await api('POST', '/api/forms', newsletterInput(null))).statusCode).toBe(403);
    expect((await api('POST', `/api/forms/${id}/publish`)).statusCode).toBe(403);
    expect((await api('DELETE', `/api/forms/${id}`)).statusCode).toBe(403);
  });
});

// ---- Public definition --------------------------------------------------------

describe('public form definition', () => {
  it('answers only for published forms, with no internal ids, readable from any site', async () => {
    const t = await tenant(ctx);
    const field = await created(t, '/api/custom-fields', {
      label: 'Birthday',
      key: 'birthday',
      type: 'date',
    });
    const { formId, publicId, audienceId } = await setup(t, {
      extra: {
        fields: [
          { key: 'email', label: 'Email', placeholder: '', required: true },
          { key: field, label: 'Birthday', placeholder: '', required: false },
        ],
      },
    });
    const res = await ctx.app.inject({
      method: 'GET',
      url: `/api/f/${publicId}`,
      headers: { origin: 'https://shop.example' },
      remoteAddress: nextIp(),
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBe('*');
    expect(res.headers['access-control-allow-credentials']).toBeUndefined();
    expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(res.headers['set-cookie']).toBeUndefined();
    const def = res.json<PublicForm>();
    expect(def.fields.map((f) => f.name)).toEqual(['email', `f_${field}`]);
    expect(def.token).toBeTruthy();
    expect(res.body).not.toContain(formId);
    expect(res.body).not.toContain(audienceId);
    expect(res.body).not.toContain(t.orgId);

    // A refresh after FORM_RETRY is not another view.
    await ctx.app.inject({
      method: 'GET',
      url: `/api/f/${publicId}?refresh=1`,
      remoteAddress: nextIp(),
    });
    let stats = (await t.api('GET', `/api/forms/${formId}/stats?days=7`)).json<FormStats>();
    expect(stats.totals.views).toBe(1);
    // A pop-up counts its view when it opens (AUD-223).
    const shown = await ctx.app.inject({
      method: 'POST',
      url: `/api/f/${publicId}/view`,
      remoteAddress: nextIp(),
      headers: { origin: 'https://shop.example' },
    });
    expect(shown.statusCode).toBe(204);
    expect(shown.headers['access-control-allow-origin']).toBe('*');
    stats = (await t.api('GET', `/api/forms/${formId}/stats?days=7`)).json<FormStats>();
    expect(stats.totals.views).toBe(2);
    expect(stats.days).toHaveLength(7);

    await t.api('POST', `/api/forms/${formId}/unpublish`);
    expect(
      (await ctx.app.inject({ method: 'GET', url: `/api/f/${publicId}`, remoteAddress: nextIp() }))
        .statusCode,
    ).toBe(404);
    expect(
      (
        await ctx.app.inject({
          method: 'GET',
          url: '/api/f/not-a-public-id',
          remoteAddress: nextIp(),
        })
      ).statusCode,
    ).toBe(404);
  });

  it('serves the embed script cross-origin, small, with an ETag', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/f/embed.js' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('javascript');
    expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(res.body).not.toContain('innerHTML');
    const again = await ctx.app.inject({
      method: 'GET',
      url: '/api/f/embed.js',
      headers: { 'if-none-match': String(res.headers.etag) },
    });
    expect(again.statusCode).toBe(304);
    const { gzipSync } = await import('node:zlib');
    expect(gzipSync(res.body).length).toBeLessThan(5 * 1024);
  });
});

// ---- Submissions and double opt-in --------------------------------------------

describe('submissions with double opt-in', () => {
  it('makes a new contact pending, emails a link, and subscribes only on POST', async () => {
    const t = await tenant(ctx);
    const { publicId, formId, audienceId } = await setup(t);
    const result = await submitted(publicId, { email: 'New@Example.org', first_name: 'Nia' });
    expect(result.confirmationRequired).toBe(true);
    expect(result.message).toContain('check your inbox');
    expect(await membership('new@example.org')).toBe('pending');

    const mailer = new MemoryMailer();
    expect(await confirmationsSent(mailer)).toHaveLength(1);
    const email = mailer.last('new@example.org');
    expect(email.subject).toBe('Confirm your subscription to Alice Org');
    const tok = confirmationToken(mailer, 'new@example.org');
    // Only the hash is stored.
    const stored = await ctx.owner.query<{ token_hash: string }>(
      'select token_hash from form_confirmations',
    );
    expect(stored.rows[0]!.token_hash).not.toContain(tok);

    // A link scanner's GET changes nothing.
    const page = await confirmPage('GET', tok);
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('Confirm subscription');
    expect(await membership('new@example.org')).toBe('pending');

    const done = await confirmPage('POST', tok);
    expect(done.statusCode).toBe(200);
    expect(done.body).toContain('Subscription confirmed');
    expect(await membership('new@example.org')).toBe('subscribed');
    expect((await confirmPage('POST', tok)).statusCode).toBe(200);

    const events = await ctx.owner.query<{
      kind: string;
      source: string;
      metadata: Record<string, unknown>;
    }>(
      `select e.kind, e.source, e.metadata from contact_events e join contacts c on c.id = e.contact_id
       where c.email = 'new@example.org' and e.audience_id = $1 order by e.id`,
      [audienceId],
    );
    expect(events.rows.map((e) => e.kind)).toEqual(['pending', 'subscribed']);
    expect(events.rows[1]!.metadata).toMatchObject({
      formId,
      confirmed: 'double_opt_in',
      consentText: expect.stringContaining('By subscribing'),
    });
    const stats = (await t.api('GET', `/api/forms/${formId}/stats`)).json<FormStats>();
    expect(stats.totals).toMatchObject({ submissions: 1, newContacts: 1, confirmations: 1 });
  });

  it('sends at most one confirmation a day per address, none to suppressed addresses, and answers the same', async () => {
    const t = await tenant(ctx);
    const { publicId, audienceId } = await setup(t);
    const first = await submitted(publicId, { email: 'twice@example.org' });
    const second = await submitted(publicId, { email: 'twice@example.org' });
    expect(second).toEqual(first);

    const suppressed = await created(t, '/api/contacts', { email: 'gone@example.org' });
    await t.api('POST', `/api/contacts/${suppressed}/suppress`, { reason: null });
    const third = await submitted(publicId, { email: 'gone@example.org' });
    expect(third).toEqual(first);
    // No confirmation is even created for it (the worker's own check is a second layer).
    const rows = await ctx.owner.query(
      `select 1 from form_confirmations fc join contacts c on c.id = fc.contact_id
       where c.email = 'gone@example.org'`,
    );
    expect(rows.rowCount).toBe(0);

    const subscribed = await created(t, '/api/contacts', {
      email: 'member@example.org',
      subscriptions: [{ audienceId, status: 'subscribed' }],
      consentAttested: true,
    });
    expect(subscribed).toBeTruthy();
    expect(await submitted(publicId, { email: 'member@example.org' })).toEqual(first);

    expect((await confirmationsSent()).map((m) => m.to)).toEqual(['twice@example.org']);
  });

  it('sends one confirmation per address per organisation, and at most three a day across organisations', async () => {
    // AUD-217: many audiences or organisations must not multiply the email.
    const victim = 'victim@example.org';
    const first = await tenant(ctx);
    const a = await setup(first);
    const b = await setup(first);
    await submitted(a.publicId, { email: victim });
    await submitted(b.publicId, { email: victim });
    // One organisation, two audiences: one email.
    expect((await confirmationsSent()).filter((m) => m.to === victim)).toHaveLength(1);
    for (let i = 0; i < 3; i += 1) {
      const other = await tenant(ctx);
      const { publicId } = await setup(other);
      expect((await submitted(publicId, { email: victim })).confirmationRequired).toBe(true);
    }
    const sent = await confirmationsSent();
    // Two more organisations get through, then the daily ceiling holds.
    expect(sent.filter((m) => m.to === victim)).toHaveLength(
      FORM_LIMITS.confirmationsPerAddressPerDay - 1,
    );
    // The counter keeps only the address's hash.
    const limits = await ctx.owner.query<{ email_hash: string; sent: number }>(
      'select email_hash, sent from form_confirmation_limits',
    );
    expect(limits.rows).toEqual([{ email_hash: expect.stringMatching(/^[0-9a-f]{64}$/), sent: 3 }]);
    // The app cannot read or change it, only claim through the function.
    await expect(
      withTenant(ctx.app.db, { organisationId: first.orgId, userId: null }, (tx) =>
        tx.execute(sql`select * from form_confirmation_limits`),
      ),
    ).rejects.toMatchObject({ cause: { code: '42501' } }); // insufficient_privilege
  });

  it('never overwrites a known contact, only fills in what is empty, and adds tags', async () => {
    const t = await tenant(ctx);
    const tag = await created(t, '/api/tags', { name: 'From form' });
    const { publicId } = await setup(t, { extra: { tagIds: [tag] } });
    await created(t, '/api/contacts', { email: 'known@example.org', lastName: 'Original' });
    const { rows: before } = await ctx.owner.query('select first_name from contacts');
    expect(before[0].first_name).toBeNull();

    await submitted(publicId, { email: 'known@example.org', first_name: 'Filled' });
    await submitted(publicId, { email: 'known@example.org', first_name: 'Overwrite' });
    const { rows } = await ctx.owner.query(
      `select c.first_name, c.last_name, (select count(*)::int from contact_tags ct where ct.contact_id = c.id) as tags
       from contacts c where c.email = 'known@example.org'`,
    );
    expect(rows[0]).toEqual({ first_name: 'Filled', last_name: 'Original', tags: 1 });
  });

  it('keeps a confirmation working after the form is deleted', async () => {
    const t = await tenant(ctx);
    const { publicId, formId } = await setup(t);
    await submitted(publicId, { email: 'late@example.org' });
    const mailer = new MemoryMailer();
    await deliverQueuedEmails(ctx, mailer);
    await t.api('DELETE', `/api/forms/${formId}`);
    expect(
      (await confirmPage('POST', confirmationToken(mailer, 'late@example.org'))).statusCode,
    ).toBe(200);
    expect(await membership('late@example.org')).toBe('subscribed');
  });

  it('refuses expired and unknown confirmation links', async () => {
    const t = await tenant(ctx);
    const { publicId } = await setup(t);
    await submitted(publicId, { email: 'slow@example.org' });
    const mailer = new MemoryMailer();
    await deliverQueuedEmails(ctx, mailer);
    await ctx.owner.query(`update form_confirmations set expires_at = now() - interval '1 minute'`);
    const tok = confirmationToken(mailer, 'slow@example.org');
    expect((await confirmPage('GET', tok)).statusCode).toBe(410);
    expect((await confirmPage('POST', tok)).statusCode).toBe(410);
    expect(await membership('slow@example.org')).toBe('pending');
    expect((await confirmPage('POST', 'x'.repeat(43))).statusCode).toBe(400);

    // The hourly cleanup removes it a day after it expired.
    await ctx.owner.query(`update form_confirmations set expires_at = now() - interval '2 days'`);
    expect(await purgeOldFormConfirmations(ctx.database.db)).toBe(1);
  });
});

describe('submissions without double opt-in', () => {
  it('subscribes at once and starts "submits a form" automations', async () => {
    const t = await tenant(ctx);
    const { publicId, formId, audienceId } = await setup(t, { doubleOptIn: false });
    const tag = await created(t, '/api/tags', { name: 'Welcomed' });
    const automation = await created(t, '/api/automations', {
      name: 'Form welcome',
      audienceId,
      trigger: { type: 'form_submitted', formId },
    });
    const detail = (await t.api('GET', `/api/automations/${automation}`)).json<{
      revision: number;
    }>();
    const save = await t.api('PATCH', `/api/automations/${automation}`, {
      revision: detail.revision,
      graph: {
        start: 'ntag',
        nodes: [{ id: 'ntag', type: 'add_tag', config: { tagId: tag }, next: null }],
      },
    });
    expect(save.statusCode, save.body).toBe(200);
    const pub = await t.api('POST', `/api/automations/${automation}/publish`);
    expect(pub.statusCode, pub.body).toBe(200);

    const result = await submitted(publicId, { email: 'quick@example.org' });
    expect(result).toMatchObject({
      confirmationRequired: false,
      message: 'Thank you for subscribing.',
    });
    expect(await membership('quick@example.org')).toBe('subscribed');
    const runs = await ctx.owner.query('select count(*)::int as n from automation_runs');
    expect(runs.rows[0].n).toBe(1);
    // Someone already subscribed starts nothing when a stranger types their address (AUD-219).
    await created(t, '/api/contacts', {
      email: 'member@example.org',
      subscriptions: [{ audienceId, status: 'subscribed' }],
      consentAttested: true,
    });
    const before = (await ctx.owner.query('select count(*)::int as n from automation_runs')).rows[0]
      .n;
    await submitted(publicId, { email: 'member@example.org' });
    const after = (await ctx.owner.query('select count(*)::int as n from automation_runs')).rows[0]
      .n;
    expect(after).toBe(before);
    // Nothing to confirm, so no email.
    expect(await confirmationsSent()).toHaveLength(0);
  });

  it('still asks someone who unsubscribed to confirm, without changing their status', async () => {
    const t = await tenant(ctx);
    const { publicId, audienceId } = await setup(t, { doubleOptIn: false });
    const id = await created(t, '/api/contacts', {
      email: 'left@example.org',
      subscriptions: [{ audienceId, status: 'subscribed' }],
      consentAttested: true,
    });
    const unsub = await t.api('PUT', `/api/contacts/${id}/subscriptions/${audienceId}`, {
      status: 'unsubscribed',
    });
    expect(unsub.statusCode, unsub.body).toBe(200);

    const result = await submitted(publicId, { email: 'left@example.org' });
    // The same answer a new address gets.
    expect(result).toMatchObject({
      confirmationRequired: false,
      message: 'Thank you for subscribing.',
    });
    expect(await membership('left@example.org')).toBe('unsubscribed');
    const mailer = new MemoryMailer();
    expect(await confirmationsSent(mailer)).toHaveLength(1);
    await confirmPage('POST', confirmationToken(mailer, 'left@example.org'));
    expect(await membership('left@example.org')).toBe('subscribed');
  });
});

// ---- Abuse controls -------------------------------------------------------------

describe('abuse controls', () => {
  it('refuses missing, early, forged and other forms’ tokens with FORM_RETRY', async () => {
    const t = await tenant(ctx);
    const { publicId } = await setup(t);
    const other = await setup(t);
    const cases: Array<Record<string, unknown>> = [
      {},
      { mlr_token: token(publicId, 500) },
      { mlr_token: token(publicId, 25 * 60 * 60 * 1000) },
      { mlr_token: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
      { mlr_token: token(other.publicId) },
    ];
    for (const extra of cases) {
      const res = await submit(
        publicId,
        { email: 'bot@example.org', ...extra },
        { withToken: false },
      );
      expect(res.statusCode, JSON.stringify(extra)).toBe(400);
      expect(res.json().error.code).toBe('FORM_RETRY');
    }
    expect(await membership('bot@example.org')).toBeNull();
  });

  it('answers a filled honeypot normally but stores nothing', async () => {
    const t = await tenant(ctx);
    const { publicId } = await setup(t);
    const res = await submitted(publicId, {
      email: 'honey@example.org',
      mlr_website: 'spam.example',
    });
    expect(res.ok).toBe(true);
    const { rows } = await ctx.owner.query('select count(*)::int as n from contacts');
    expect(rows[0].n).toBe(0);
    // The same answer as a real sign-up, so a bot cannot tell (AUD-222).
    expect(await submitted(publicId, { email: 'real@example.org' })).toEqual(res);
  });

  it('refuses other websites when the form lists its domains', async () => {
    const t = await tenant(ctx);
    const { publicId } = await setup(t, {
      extra: { allowedDomains: ['shop.example', '*.blog.example'] },
    });
    const evil = await submit(
      publicId,
      { email: 'a@example.org' },
      { origin: 'https://evil.example' },
    );
    expect(evil.statusCode).toBe(403);
    expect(
      (await submit(publicId, { email: 'b@example.org' }, { origin: 'https://shop.example' }))
        .statusCode,
    ).toBe(200);
    expect(
      (await submit(publicId, { email: 'c@example.org' }, { origin: 'https://www.blog.example' }))
        .statusCode,
    ).toBe(200);
    expect(
      (await submit(publicId, { email: 'd@example.org' }, { origin: ORIGIN })).statusCode,
    ).toBe(200);
  });

  it('limits submissions from one address', async () => {
    const t = await tenant(ctx);
    const { publicId } = await setup(t);
    const ip = '203.0.113.77';
    const codes: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      codes.push((await submit(publicId, { email: `r${i}@example.org` }, { ip })).statusCode);
    }
    expect(codes).toEqual([200, 200, 200, 200, 200, 429]);
  });

  it('limits IPv6 clients by their /64, so rotating addresses does not help', async () => {
    // AUD-221.
    expect(clientKey('2001:db8:1:2::1')).toBe(clientKey('2001:0db8:0001:0002:ffff::9'));
    expect(clientKey('2001:db8:1:2::1')).not.toBe(clientKey('2001:db8:1:3::1'));
    expect(clientKey('203.0.113.5')).toBe('203.0.113.5');
    expect(clientKey('::ffff:203.0.113.5')).toBe('::ffff:203.0.113.5');
    const t = await tenant(ctx);
    const { publicId } = await setup(t);
    const codes: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      const ip = `2001:db8:77:1::${(i + 1).toString(16)}`;
      codes.push((await submit(publicId, { email: `v${i}@example.org` }, { ip })).statusCode);
    }
    expect(codes).toEqual([200, 200, 200, 200, 200, 429]);
  });

  it('validates with the contact rules and names the inputs', async () => {
    const t = await tenant(ctx);
    const { publicId } = await setup(t);
    const res = await submit(publicId, { email: 'not an email' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.fieldErrors.email).toBeDefined();
    const big = await submit(publicId, { email: 'x@example.org', first_name: 'y'.repeat(20_000) });
    expect(big.statusCode).toBe(413);
  });
});

// ---- Hosted pages ---------------------------------------------------------------

describe('hosted pages', () => {
  const page = (method: 'GET' | 'POST', url: string, payload?: string) =>
    ctx.app.inject({
      method,
      url,
      remoteAddress: nextIp(),
      ...(payload === undefined
        ? {}
        : {
            payload,
            headers: { 'content-type': 'application/x-www-form-urlencoded', origin: ORIGIN },
          }),
    });

  it('renders escaped content under a strict CSP that allows framing', async () => {
    const t = await tenant(ctx);
    const { publicId } = await setup(t, {
      extra: { content: { heading: '<script>alert(1)</script>', buttonLabel: 'Join "now"' } },
    });
    const res = await page('GET', `/f/${publicId}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    const csp = String(res.headers['content-security-policy']);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain('frame-ancestors *');
    expect(csp).not.toContain('script-src');
    expect(res.headers['x-frame-options']).toBeUndefined();
    expect(res.body).not.toContain('<script>');
    expect(res.body).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(res.body).toContain('Join &quot;now&quot;');
    expect(res.body).toContain('name="mlr_token"');
  });

  it('limits framing to the listed domains', async () => {
    const t = await tenant(ctx);
    const { publicId } = await setup(t, { extra: { allowedDomains: ['shop.example'] } });
    const res = await page('GET', `/f/${publicId}`);
    expect(String(res.headers['content-security-policy'])).toContain(
      "frame-ancestors 'self' https://shop.example",
    );
  });

  it('works without JavaScript: errors re-render, success shows the message', async () => {
    const t = await tenant(ctx);
    const { publicId } = await setup(t);
    const tok = encodeURIComponent(token(publicId));
    const bad = await page('POST', `/f/${publicId}`, `mlr_token=${tok}&email=nope`);
    expect(bad.statusCode).toBe(400);
    expect(bad.body).toContain('aria-invalid="true"');
    expect(bad.body).toContain('value="nope"');

    const ok = await page('POST', `/f/${publicId}`, `mlr_token=${tok}&email=page%40example.org`);
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.body).toContain('Thank you for subscribing.');
    expect(await membership('page@example.org')).toBe('pending');
  });

  it('asks with choices on the hosted page and stores what was chosen', async () => {
    const t = await tenant(ctx);
    const make = (label: string, type: string) =>
      created(t, '/api/custom-fields', { label, key: label.toLowerCase(), type });
    const [topics, size, terms] = [
      await make('Topics', 'text'),
      await make('Size', 'text'),
      await make('Terms', 'boolean'),
    ];
    const { publicId } = await setup(t, {
      extra: {
        fields: [
          { key: 'email', label: 'Email', required: true },
          { key: topics, label: 'Topics', input: 'checkboxes', options: ['News', '<b>Offers</b>'] },
          { key: size, label: 'Size', input: 'select', options: ['Small', 'Large'] },
          { key: terms, label: 'I agree', input: 'agreement' },
        ],
      },
    });
    const tok = encodeURIComponent(token(publicId));
    const start = `mlr_token=${tok}&email=choice%40example.org`;
    const chosen = `&f_${topics}=News&f_${topics}=${encodeURIComponent('<b>Offers</b>')}&f_${size}=Large`;
    // Not agreed: the page comes back with every answer kept.
    const bad = await page('POST', `/f/${publicId}`, start + chosen);
    expect(bad.statusCode).toBe(400);
    expect(bad.body).toContain('Tick this box to continue');
    expect(bad.body).toContain('value="News" checked');
    expect(bad.body).toContain('value="&lt;b&gt;Offers&lt;/b&gt;" checked');
    expect(bad.body).toContain('<option value="Large" selected>');
    expect(bad.body).not.toContain('<b>Offers');

    const forged = await page('POST', `/f/${publicId}`, `${start}&f_${size}=Huge&f_${terms}=on`);
    expect(forged.statusCode).toBe(400);

    const ok = await page('POST', `/f/${publicId}`, `${start + chosen}&f_${terms}=on`);
    expect(ok.statusCode, ok.body).toBe(200);
    const { rows } = await ctx.owner.query(
      `select attributes from contacts where email = 'choice@example.org'`,
    );
    expect(rows[0]!.attributes).toEqual({
      [topics]: 'News, <b>Offers</b>',
      [size]: 'Large',
      [terms]: true,
    });
  });

  it('sends people to the thank-you page or the organisation’s own address', async () => {
    const t = await tenant(ctx);
    const thanks = await setup(t, {
      extra: { content: { afterSubmit: 'page', successMessage: 'See you soon.' } },
    });
    const tok = encodeURIComponent(token(thanks.publicId));
    const res = await page(
      'POST',
      `/f/${thanks.publicId}`,
      `mlr_token=${tok}&email=p1%40example.org`,
    );
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe(`/f/${thanks.publicId}/thanks?confirm=1`);
    const shown = await page('GET', String(res.headers.location));
    expect(shown.body).toContain('See you soon.');
    expect(shown.body).toContain('check your inbox');

    const away = await setup(t, {
      extra: { content: { afterSubmit: 'redirect', redirectUrl: 'https://alice.example/welcome' } },
    });
    const tok2 = encodeURIComponent(token(away.publicId));
    const out = await page(
      'POST',
      `/f/${away.publicId}`,
      `mlr_token=${tok2}&email=p2%40example.org`,
    );
    expect(out.statusCode).toBe(303);
    expect(out.headers.location).toBe('https://alice.example/welcome');
    const csp = String(
      (await page('GET', `/f/${away.publicId}`)).headers['content-security-policy'],
    );
    expect(csp).toContain("form-action 'self' https://alice.example");
  });

  it('shows a plain page for unknown forms', async () => {
    const res = await page('GET', '/f/AAAAAAAAAAAAAAAA');
    expect(res.statusCode).toBe(404);
    expect(res.body).toContain('not available');
  });
});
