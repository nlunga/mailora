/** Automations (slice 16, ADR-0013). */
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type {
  AutomationDetail,
  AutomationEmail,
  AutomationGraphInput,
  AutomationRunPage,
  AutomationRunStep,
  AutomationSummary,
  AutomationTrigger,
} from '@mailora/shared';
import {
  handleAutomationSweep,
  handleAutomationTick,
  type AutomationDeps,
} from '../src/jobs/automations.js';
import { handleCampaignDelivery, type DeliveryDeps } from '../src/jobs/delivery.js';
import { createMemoryProvider } from '../src/delivery/providers.js';
import { withTenant } from '../src/db/tenant.js';
import { recordContactEvents } from '../src/modules/contacts/service.js';
import type { WebhookRequest, WebhookResult } from '../src/modules/automations/webhook.js';
import { campaignFixtures, type Seeded } from './campaign-fixtures.js';
import { testSecretBox } from './domain-fixtures.js';
import { ORIGIN, createTestContext, resetDatabase, type TestContext } from './helpers.js';
import { memberWithRole, tenant, type Tenant } from './tenant-helpers.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx.close());
beforeEach(async () => resetDatabase(ctx.owner));

// The trigger-kept counts (AUD-213) must equal a full recount after every test:
// enrolment, the worker, retries, cancels, deletions and bulk inserts all write runs.
afterEach(async () => {
  const drift = await ctx.owner.query(`
    with truth_status as (
      select automation_id, status, count(*) as n from automation_runs group by 1, 2
    ), truth_node as (
      select automation_id, node_id, sum(current) as current, sum(done) as done from (
        select automation_id, node_id, count(*) as current, 0 as done from automation_runs
        where status in ('active', 'waiting') and node_id is not null group by 1, 2
        union all
        select automation_id, node_id, 0, count(*) from automation_run_steps
        where outcome in ('done', 'skipped') group by 1, 2
      ) x group by 1, 2
    )
    select 'status' as kind, coalesce(t.automation_id, c.automation_id)::text as automation,
           coalesce(t.status, c.status) as key, coalesce(t.n, 0) as truth, coalesce(c.n, 0) as kept
    from truth_status t full join automation_run_counts c
      on c.automation_id = t.automation_id and c.status = t.status
    where coalesce(t.n, 0) <> coalesce(c.n, 0)
    union all
    select 'node', coalesce(t.automation_id, c.automation_id)::text, coalesce(t.node_id, c.node_id),
           coalesce(t.current, 0) * 1000000 + coalesce(t.done, 0),
           coalesce(c.current, 0) * 1000000 + coalesce(c.done, 0)
    from truth_node t full join automation_node_counts c
      on c.automation_id = t.automation_id and c.node_id = t.node_id
    where coalesce(t.current, 0) <> coalesce(c.current, 0) or coalesce(t.done, 0) <> coalesce(c.done, 0)`);
  expect(drift.rows).toEqual([]);
});

const { seeded, created, contact, sendableDocument } = campaignFixtures(() => ctx);

// ---- Helpers ----------------------------------------------------------------

async function newAutomation(
  t: Tenant,
  s: Seeded,
  trigger: AutomationTrigger | Record<string, unknown> = { type: 'subscribed' },
) {
  return created(t, '/api/automations', { name: 'Welcome', audienceId: s.newsletter, trigger });
}

async function detail(t: Tenant, id: string) {
  const res = await t.api('GET', `/api/automations/${id}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json<AutomationDetail>();
}

async function save(t: Tenant, id: string, body: Record<string, unknown>) {
  const { revision } = await detail(t, id);
  return t.api('PATCH', `/api/automations/${id}`, { revision, ...body });
}

async function saved(t: Tenant, id: string, body: Record<string, unknown>) {
  const res = await save(t, id, body);
  expect(res.statusCode, res.body).toBe(200);
}

/** A sendable email for the automation. */
async function addEmail(t: Tenant, id: string): Promise<AutomationEmail> {
  const res = await t.api('POST', `/api/automations/${id}/emails`, {});
  expect(res.statusCode, res.body).toBe(201);
  const email = res.json<AutomationEmail>();
  await ctx.owner.query('update email_designs set document = $1 where id = $2', [
    JSON.stringify(sendableDocument()),
    email.designId,
  ]);
  const patch = await t.api('PATCH', `/api/automations/${id}/emails/${email.campaignId}`, {
    fromName: 'Alice Org',
    fromEmail: 'news@alice.example',
    subject: 'Welcome, {{contact.first_name|there}}',
  });
  expect(patch.statusCode, patch.body).toBe(204);
  return email;
}

async function publish(t: Tenant, id: string) {
  const res = await t.api('POST', `/api/automations/${id}/publish`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json<AutomationDetail>();
}

/** Welcome series: email, wait two days, then "opened?" → tag, else webhook. */
async function welcomeSeries(t: Tenant, s: Seeded, trigger?: AutomationTrigger) {
  const id = await newAutomation(t, s, trigger);
  const email = await addEmail(t, id);
  const tag = await created(t, '/api/tags', { name: 'Engaged' });
  const graph: AutomationGraphInput = {
    start: 'nemail',
    nodes: [
      { id: 'nemail', type: 'send_email', config: { campaignId: email.campaignId }, next: 'nwait' },
      { id: 'nwait', type: 'wait', config: { amount: 2, unit: 'days' }, next: 'ncheck' },
      {
        id: 'ncheck',
        type: 'condition',
        config: { rule: { kind: 'email_activity', nodeId: 'nemail', action: 'opened' } },
        yes: 'ntag',
        no: 'nhook',
      },
      { id: 'ntag', type: 'add_tag', config: { tagId: tag }, next: null },
      { id: 'nhook', type: 'webhook', config: { url: 'https://hooks.example.com/in' }, next: null },
    ],
  };
  await saved(t, id, { graph });
  return { id, email, tag };
}

function engine() {
  const enqueued: Array<{ organisationId: string; campaignId: string }> = [];
  const webhooks: WebhookRequest[] = [];
  let reply: (r: WebhookRequest) => WebhookResult | Promise<WebhookResult> = () => ({
    ok: true,
    status: 200,
  });
  const deps: AutomationDeps = {
    db: ctx.database.db,
    secretBox: testSecretBox,
    concurrency: 2,
    enqueueDelivery: async (_tx, job) => {
      enqueued.push(job);
    },
    sendWebhook: async (r) => {
      webhooks.push(r);
      return reply(r);
    },
  };
  return {
    deps,
    enqueued,
    webhooks,
    replyWith: (fn: (r: WebhookRequest) => WebhookResult | Promise<WebhookResult>) => {
      reply = fn;
    },
    tick: () => handleAutomationTick(deps, { budgetMs: 10_000 }),
  };
}

function deliveryDeps() {
  const provider = createMemoryProvider((m, i) => ({ ok: true, messageId: `msg-${i}-${m.to}` }));
  const d: DeliveryDeps = {
    db: ctx.database.db,
    provider,
    renderer: ctx.app.renderer,
    limiter: { take: async () => {} },
    appOrigin: ORIGIN,
    unsubscribeSecret: ctx.app.config.UNSUBSCRIBE_SECRET,
    settings: { concurrency: 1 },
    domainPolicy: 'require',
    secretBox: testSecretBox,
    enqueue: async () => {},
  };
  return { ...d, provider };
}

type Run = {
  id: string;
  contact_id: string;
  status: string;
  node_id: string | null;
  attempts: number;
  reason: string | null;
  wake_at: Date | null;
};
async function runsOf(automationId: string) {
  return (
    await ctx.owner.query<Run>(
      'select id, contact_id, status, node_id, attempts, reason, wake_at from automation_runs where automation_id = $1 order by id',
      [automationId],
    )
  ).rows;
}

const wakeAll = (automationId: string) =>
  ctx.owner.query(
    `update automation_runs set wake_at = now() - interval '1 second'
     where automation_id = $1 and status in ('active', 'waiting')`,
    [automationId],
  );

async function newSubscriber(t: Tenant, s: Seeded, email = 'new@example.org') {
  return contact(t, email, [{ audienceId: s.newsletter, status: 'subscribed' }]);
}

// ---- API ----------------------------------------------------------------------

describe('automations API', () => {
  it('creates, lists and saves an automation with revision checks', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await newAutomation(t, s);
    const list = (await t.api('GET', '/api/automations')).json<AutomationSummary[]>();
    expect(list).toEqual([
      expect.objectContaining({
        id,
        name: 'Welcome',
        status: 'draft',
        audience: { id: s.newsletter, name: 'Newsletter' },
        trigger: { type: 'subscribed', includeImports: false },
        counts: { entered: 0, inProgress: 0, completed: 0, exited: 0, failed: 0 },
      }),
    ]);
    const d = await detail(t, id);
    expect(d.issues.map((i) => i.code)).toEqual(['NO_STEPS']);
    expect((await save(t, id, { name: 'Hello' })).statusCode).toBe(200);
    // A stale revision is refused.
    const stale = await t.api('PATCH', `/api/automations/${id}`, {
      revision: d.revision,
      name: 'X',
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('REVISION_CONFLICT');
  });

  it('validates input and references', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const bad = await t.api('POST', '/api/automations', {
      name: 'X',
      audienceId: s.newsletter,
      trigger: { type: 'nope' },
    });
    expect(bad.statusCode).toBe(400);
    const missing = await t.api('POST', '/api/automations', {
      name: 'X',
      audienceId: '00000000-0000-4000-8000-000000000000',
      trigger: { type: 'subscribed' },
    });
    expect(missing.statusCode).toBe(400);
    const id = await newAutomation(t, s);
    // A step cannot name another campaign (not this automation's email).
    const other = await created(t, '/api/campaigns', { name: 'Other' });
    const res = await save(t, id, {
      graph: {
        start: 'na',
        nodes: [{ id: 'na', type: 'send_email', config: { campaignId: other }, next: null }],
      },
    });
    expect(res.statusCode).toBe(400);
  });

  it('keeps automation emails out of campaign lists and campaign routes', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const { email } = await welcomeSeries(t, s);
    const list = await t.api('GET', '/api/campaigns');
    expect(JSON.stringify(list.json())).not.toContain(email.campaignId);
    expect((await t.api('GET', `/api/campaigns/${email.campaignId}`)).statusCode).toBe(404);
    expect(
      (await t.api('PATCH', `/api/campaigns/${email.campaignId}`, { subject: 'x' })).statusCode,
    ).toBe(404);
    expect((await t.api('DELETE', `/api/campaigns/${email.campaignId}`)).statusCode).toBe(404);
    // The builder shows the email as the automation's.
    const design = (await t.api('GET', `/api/designs/${email.designId}`)).json();
    expect(design.campaign).toEqual(
      expect.objectContaining({
        id: email.campaignId,
        editable: true,
        automationId: expect.any(String),
      }),
    );
  });

  it('refuses to publish with problems, then publishes and freezes the emails', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const { id, email } = await welcomeSeries(t, s);
    // Remove the subject: the email check fails.
    await t.api('PATCH', `/api/automations/${id}/emails/${email.campaignId}`, { subject: '' });
    const refused = await t.api('POST', `/api/automations/${id}/publish`);
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error.code).toBe('AUTOMATION_NOT_READY');
    await t.api('PATCH', `/api/automations/${id}/emails/${email.campaignId}`, { subject: 'Hi' });
    const d = await publish(t, id);
    expect(d.status).toBe('active');
    expect(d.unpublishedChanges).toBe(false);
    expect(d.emails).toEqual([
      expect.objectContaining({ campaignId: email.campaignId, status: 'sending' }),
    ]);
    const [c] = (
      await ctx.owner.query<{ sent_document: unknown; audience_id: string }>(
        'select sent_document, audience_id from campaigns where id = $1',
        [email.campaignId],
      )
    ).rows;
    expect(c!.sent_document).not.toBeNull();
    expect(c!.audience_id).toBe(s.newsletter);
    // A live email is locked, in settings and in the builder.
    expect(
      (await t.api('PATCH', `/api/automations/${id}/emails/${email.campaignId}`, { subject: 'x' }))
        .statusCode,
    ).toBe(409);
    const design = (await t.api('GET', `/api/designs/${email.designId}`)).json();
    const put = await t.api('PUT', `/api/designs/${email.designId}`, {
      revision: design.revision,
      name: 'x',
    });
    expect(put.statusCode).toBe(409);
    // The audience is fixed once published.
    const move = await save(t, id, { audienceId: s.partners });
    expect(move.statusCode).toBe(409);
    // Webhook signing secret exists, and audit records the publish.
    const secret = await t.api('GET', `/api/automations/${id}/webhook-secret`);
    expect(secret.json().secret).toMatch(/^[0-9a-f]{64}$/);
    const audit = await ctx.owner.query(
      `select 1 from audit_logs where action = 'automation.published' and target_id = $1`,
      [id],
    );
    expect(audit.rowCount).toBe(1);
  });

  it('enforces permissions', async () => {
    const { owner, api: viewer } = await memberWithRole(ctx, 'read_only');
    const s = await seeded(owner);
    const id = await newAutomation(owner, s);
    expect((await viewer('GET', `/api/automations/${id}`)).statusCode).toBe(200);
    expect(
      (
        await viewer('POST', '/api/automations', {
          name: 'X',
          audienceId: s.newsletter,
          trigger: { type: 'subscribed' },
        })
      ).statusCode,
    ).toBe(403);
    expect((await viewer('POST', `/api/automations/${id}/publish`)).statusCode).toBe(403);
    expect((await viewer('GET', `/api/automations/${id}/webhook-secret`)).statusCode).toBe(403);
    const { api: campaignManager, owner: o2 } = await memberWithRole(ctx, 'campaign_manager');
    const s2 = await seeded(o2);
    const id2 = await newAutomation(o2, s2);
    expect((await campaignManager('POST', `/api/automations/${id2}/emails`, {})).statusCode).toBe(
      403,
    );
  });

  it('keeps organisations apart', async () => {
    const a = await tenant(ctx, 'Alice');
    const s = await seeded(a);
    const id = await newAutomation(a, s);
    const b = await tenant(ctx, 'Bob');
    expect((await b.api('GET', `/api/automations/${id}`)).statusCode).toBe(404);
    expect((await b.api('GET', '/api/automations')).json()).toEqual([]);
    expect((await b.api('POST', `/api/automations/${id}/publish`)).statusCode).toBe(404);
  });
});

// ---- Enrolment ----------------------------------------------------------------

describe('starting automations', () => {
  it('enrols new subscribers of the audience, once, and nobody before publishing', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const { id } = await welcomeSeries(t, s);
    await newSubscriber(t, s, 'early@example.org');
    expect(await runsOf(id)).toEqual([]);
    await publish(t, id);
    const ned = await newSubscriber(t, s);
    // Someone joining another audience does not enter.
    await contact(t, 'partner@example.org', [{ audienceId: s.partners, status: 'subscribed' }]);
    // Pending (not yet subscribed) does not enter.
    await contact(t, 'pending@example.org', [{ audienceId: s.newsletter, status: 'pending' }]);
    const runs = await runsOf(id);
    expect(runs).toEqual([
      expect.objectContaining({ contact_id: ned, status: 'active', node_id: 'nemail' }),
    ]);
  });

  it('starts from imports only when the trigger asks for them', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const { id } = await welcomeSeries(t, s);
    await publish(t, id);
    const imported = async () => {
      const contactId = await contact(t, `imp${Math.random()}@example.org`, []);
      await ctx.owner.query(
        `insert into audience_memberships (organisation_id, audience_id, contact_id, status, source, status_changed_at, subscribed_at)
         values ($1, $2, $3, 'subscribed', 'import', now(), now())`,
        [t.orgId, s.newsletter, contactId],
      );
      await withTenant(ctx.database.db, { organisationId: t.orgId, userId: null }, (tx) =>
        recordContactEvents(tx, { organisationId: t.orgId, actorUserId: null, ipAddress: null }, [
          { contactId, kind: 'subscribed', audienceId: s.newsletter, source: 'import' },
        ]),
      );
      return contactId;
    };
    await imported();
    expect(await runsOf(id)).toEqual([]);
    await saved(t, id, { trigger: { type: 'subscribed', includeImports: true } });
    await publish(t, id);
    const c = await imported();
    expect((await runsOf(id)).map((r) => r.contact_id)).toEqual([c]);
  });

  it('starts on a tag being added and follows the re-entry setting', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const vip = await created(t, '/api/tags', { name: 'VIP' });
    const id = await newAutomation(t, s, { type: 'tag_added', tagId: vip });
    await saved(t, id, {
      graph: {
        start: 'na',
        nodes: [{ id: 'na', type: 'wait', config: { amount: 1, unit: 'hours' }, next: null }],
      },
    });
    await publish(t, id);
    const tagAnn = (tagIds: string[]) => t.api('PUT', `/api/contacts/${s.ann}/tags`, { tagIds });
    await tagAnn([vip]);
    expect(await runsOf(id)).toHaveLength(1);
    // Finish the run, take the tag off and add it again: "once" keeps them out.
    await ctx.owner.query(
      `update automation_runs set status = 'completed', finished_at = now(), wake_at = null`,
    );
    await ctx.owner.query(`update automation_runs set entered_at = now() - interval '30 days'`);
    await tagAnn([]);
    await tagAnn([vip]);
    expect(await runsOf(id)).toHaveLength(1);
    // "repeat": again, but not within a day of the last time.
    await ctx.owner.query(`update automation_runs set entered_at = now()`);
    await saved(t, id, { reentry: 'repeat' });
    await tagAnn([]);
    await tagAnn([vip]);
    expect(await runsOf(id)).toHaveLength(1);
    await ctx.owner.query(`update automation_runs set entered_at = now() - interval '25 hours'`);
    await tagAnn([]);
    await tagAnn([vip]);
    expect(await runsOf(id)).toHaveLength(2);
    // Only subscribed, emailable members of the audience enter.
    const left = await newSubscriber(t, s, 'left@example.org');
    await ctx.owner.query(
      `update audience_memberships set status = 'unsubscribed', unsubscribed_at = now() where contact_id = $1`,
      [left],
    );
    const pending = await contact(t, 'waiting@example.org', [
      { audienceId: s.newsletter, status: 'pending' },
    ]);
    const bounced = await newSubscriber(t, s, 'bounced@example.org');
    await ctx.owner.query(`update contacts set email_status = 'bounced' where id = $1`, [bounced]);
    for (const c of [left, pending, bounced]) {
      const res = await t.api('PUT', `/api/contacts/${c}/tags`, { tagIds: [vip] });
      expect(res.statusCode, res.body).toBe(200);
    }
    // Nor while the automation is paused.
    expect((await t.api('POST', `/api/automations/${id}/pause`)).statusCode).toBe(200);
    const later = await newSubscriber(t, s, 'later@example.org');
    await t.api('PUT', `/api/contacts/${later}/tags`, { tagIds: [vip] });
    expect((await runsOf(id)).map((r) => r.contact_id)).toEqual([s.ann, s.ann]);
    // Contacts outside the audience never enter (eve is in it; partners-only are not).
    const outsider = await contact(t, 'out@example.org', []);
    await t.api('PUT', `/api/contacts/${outsider}/tags`, { tagIds: [vip] });
    expect((await runsOf(id)).map((r) => r.contact_id)).not.toContain(outsider);
  });

  it('starts on a field change', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const plan = await created(t, '/api/custom-fields', {
      label: 'Plan',
      key: 'plan',
      type: 'text',
    });
    const id = await newAutomation(t, s, { type: 'field_updated', field: plan });
    await saved(t, id, {
      graph: {
        start: 'na',
        nodes: [{ id: 'na', type: 'wait', config: { amount: 1, unit: 'hours' }, next: null }],
      },
    });
    await publish(t, id);
    await t.api('PATCH', `/api/contacts/${s.ann}`, { firstName: 'Annie' });
    expect(await runsOf(id)).toHaveLength(0);
    await t.api('PATCH', `/api/contacts/${s.ann}`, { attributes: { [plan]: 'pro' } });
    expect(await runsOf(id)).toHaveLength(1);
  });
});

// ---- Execution ----------------------------------------------------------------

describe('running automations', () => {
  it('sends, waits, branches on opens, and records every step', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const { id, email, tag } = await welcomeSeries(t, s);
    await publish(t, id);
    const ned = await newSubscriber(t, s);
    const e = engine();
    const first = await e.tick();
    expect(first).toEqual(expect.objectContaining({ runs: 1, steps: 2, errors: 0 }));
    expect(e.enqueued).toEqual([{ organisationId: t.orgId, campaignId: email.campaignId }]);
    const [run] = await runsOf(id);
    expect(run).toEqual(expect.objectContaining({ status: 'waiting', node_id: 'nwait' }));
    expect(new Date(run!.wake_at!).getTime()).toBeGreaterThan(Date.now() + 47 * 3600_000);

    // Delivery sends it like a campaign, then waits for the next contact.
    const d = deliveryDeps();
    const outcome = await handleCampaignDelivery(d, {
      organisationId: t.orgId,
      campaignId: email.campaignId,
    });
    expect(outcome).toEqual(expect.objectContaining({ status: 'idle', sent: 1 }));
    expect(d.provider.sent.map((m) => m.to)).toEqual(['new@example.org']);
    const [c] = (
      await ctx.owner.query('select status from campaigns where id = $1', [email.campaignId])
    ).rows;
    expect(c.status).toBe('sending');
    const dirty = await ctx.owner.query('select 1 from analytics_dirty where campaign_id = $1', [
      email.campaignId,
    ]);
    expect(dirty.rowCount).toBe(1);

    // Two days later, having opened it: tagged.
    await ctx.owner.query(
      `update campaign_recipients set human_opened_at = now(), opened_at = now() where campaign_id = $1`,
      [email.campaignId],
    );
    await wakeAll(id);
    await e.tick();
    const [done] = await runsOf(id);
    expect(done).toEqual(expect.objectContaining({ status: 'completed', node_id: null }));
    const tags = await ctx.owner.query(
      'select 1 from contact_tags where contact_id = $1 and tag_id = $2',
      [ned, tag],
    );
    expect(tags.rowCount).toBe(1);
    const history = await ctx.owner.query<{ source: string; metadata: Record<string, unknown> }>(
      `select source, metadata from contact_events where contact_id = $1 and kind = 'tags_changed'`,
      [ned],
    );
    expect(history.rows[0]).toEqual({
      source: 'automation',
      metadata: expect.objectContaining({ added: ['Engaged'], automationId: id }),
    });
    const steps = (await t.api('GET', `/api/automations/${id}/runs/${done!.id}/steps`)).json<
      AutomationRunStep[]
    >();
    expect(steps.map((x) => [x.nodeId, x.outcome, x.detail])).toEqual([
      ['nemail', 'done', 'Queued for sending.'],
      ['nwait', 'waiting', null],
      ['nwait', 'done', null],
      ['ncheck', 'done', 'Yes'],
      ['ntag', 'done', null],
    ]);
    const after = await detail(t, id);
    expect(after.counts).toEqual(expect.objectContaining({ entered: 1, completed: 1 }));
    expect(after.steps.nemail).toEqual({ current: 0, done: 1 });
  });

  it('calls webhooks signed, retries failures with back-off, and fails after the last attempt', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const { id } = await welcomeSeries(t, s);
    await publish(t, id);
    await newSubscriber(t, s);
    const e = engine();
    await e.tick();
    await wakeAll(id);
    // Not opened: the webhook branch. The receiver is down.
    e.replyWith(() => ({ ok: false, retry: true, detail: 'The address replied HTTP 503.' }));
    await e.tick();
    expect(e.webhooks).toHaveLength(1);
    const call = e.webhooks[0]!;
    expect(call.url).toBe('https://hooks.example.com/in');
    const body = JSON.parse(call.body);
    expect(body).toEqual(
      expect.objectContaining({
        type: 'automation.step',
        automation: { id, name: 'Welcome' },
        contact: expect.objectContaining({ email: 'new@example.org' }),
        run: expect.objectContaining({ attempt: 1 }),
      }),
    );
    const { secret } = (await t.api('GET', `/api/automations/${id}/webhook-secret`)).json();
    expect(call.secret).toBe(secret);
    let [run] = await runsOf(id);
    expect(run).toEqual(
      expect.objectContaining({ status: 'active', node_id: 'nhook', attempts: 1 }),
    );
    expect(new Date(run!.wake_at!).getTime()).toBeGreaterThan(Date.now() + 50_000);
    // Not due yet: nothing happens.
    await e.tick();
    expect(e.webhooks).toHaveLength(1);
    for (let i = 2; i <= 5; i++) {
      await wakeAll(id);
      await e.tick();
    }
    expect(e.webhooks).toHaveLength(5);
    expect(e.webhooks.every((w) => w.idempotencyKey === call.idempotencyKey)).toBe(true);
    [run] = await runsOf(id);
    expect(run).toEqual(
      expect.objectContaining({ status: 'failed', reason: expect.stringMatching(/503/) }),
    );
    // A team member tries again once the receiver is back.
    e.replyWith(() => ({ ok: true, status: 204 }));
    expect((await t.api('POST', `/api/automations/${id}/runs/${run!.id}/retry`)).statusCode).toBe(
      204,
    );
    await e.tick();
    [run] = await runsOf(id);
    expect(run!.status).toBe('completed');
    const page = (await t.api('GET', `/api/automations/${id}/runs`)).json<AutomationRunPage>();
    expect(page.runs[0]).toEqual(
      expect.objectContaining({
        status: 'completed',
        contact: expect.objectContaining({ email: 'new@example.org' }),
      }),
    );
  });

  it('exits, not completes, a contact whose webhook step a publish removed mid-call (AUD-215)', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const { id } = await welcomeSeries(t, s);
    await publish(t, id);
    await newSubscriber(t, s);
    const e = engine();
    await e.tick();
    await wakeAll(id);
    // While the call is out, a team member publishes a version without the webhook.
    e.replyWith(async () => {
      const d = await detail(t, id);
      await saved(t, id, {
        revision: d.revision,
        graph: {
          ...d.graph,
          nodes: d.graph.nodes
            .filter((n) => n.id !== 'nhook')
            .map((n) => (n.id === 'ncheck' ? { ...n, no: null } : n)),
        },
      });
      await publish(t, id);
      return { ok: true, status: 200 };
    });
    await e.tick();
    expect(e.webhooks).toHaveLength(1);
    const [run] = await runsOf(id);
    expect(run).toEqual(
      expect.objectContaining({ status: 'exited', reason: expect.stringMatching(/removed/) }),
    );
  });

  it('holds a webhook step over the per-host limit without spending an attempt (AUD-203)', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const { id } = await welcomeSeries(t, s);
    await publish(t, id);
    await newSubscriber(t, s);
    const e = engine();
    await e.tick();
    await wakeAll(id);
    const asked: string[] = [];
    e.deps.outboundLimit = async (organisationId, url) => {
      asked.push(`${organisationId === t.orgId} ${url}`);
      return false;
    };
    const out = await e.tick();
    expect(out.held).toBe(1);
    expect(e.webhooks).toHaveLength(0);
    expect(asked).toEqual(['true https://hooks.example.com/in']);
    const [run] = await runsOf(id);
    expect(run).toEqual(
      expect.objectContaining({ status: 'active', node_id: 'nhook', attempts: 0 }),
    );
    const wait = new Date(run!.wake_at!).getTime() - Date.now();
    expect(wait).toBeGreaterThan(20_000);
    expect(wait).toBeLessThan(40_000);
    // Once the limit allows it, the call goes out as attempt 1.
    e.deps.outboundLimit = async () => true;
    await wakeAll(id);
    await e.tick();
    expect(e.webhooks).toHaveLength(1);
    expect(JSON.parse(e.webhooks[0]!.body).run.attempt).toBe(1);
  });

  it('fails at once when a webhook is refused for good', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const { id } = await welcomeSeries(t, s);
    await publish(t, id);
    await newSubscriber(t, s);
    const e = engine();
    await e.tick();
    await wakeAll(id);
    e.replyWith(() => ({
      ok: false,
      retry: false,
      detail: 'The address points to a private network.',
    }));
    await e.tick();
    const [run] = await runsOf(id);
    expect(run).toEqual(
      expect.objectContaining({ status: 'failed', reason: expect.stringMatching(/private/) }),
    );
  });

  it('shares each batch of due runs fairly between organisations (AUD-208)', async () => {
    const published = async () => {
      const t = await tenant(ctx);
      const s = await seeded(t);
      const id = await newAutomation(t, s);
      await saved(t, id, {
        graph: {
          start: 'na',
          nodes: [{ id: 'na', type: 'wait', config: { amount: 1, unit: 'hours' }, next: null }],
        },
      });
      await publish(t, id);
      return { t, id };
    };
    const dueRuns = async (orgId: string, automationId: string, n: number, age: string) => {
      const contacts = (
        await ctx.owner.query<{ id: string }>(
          `insert into contacts (organisation_id, email)
           select $1, 'due' || g || '-' || gen_random_uuid() || '@example.org'
           from generate_series(1, $2::int) g returning id`,
          [orgId, n],
        )
      ).rows;
      await ctx.owner.query(
        `insert into automation_runs (organisation_id, automation_id, contact_id, status, node_id, wake_at)
         select $1, $2, c, 'waiting', 'na', now() - $4::interval
         from unnest($3::uuid[]) c`,
        [orgId, automationId, contacts.map((c) => c.id), age],
      );
    };
    // A busy organisation with a large, older backlog; a quiet one with one newer run.
    const busy = await published();
    const quiet = await published();
    await dueRuns(busy.t.orgId, busy.id, 60, '2 hours');
    await dueRuns(quiet.t.orgId, quiet.id, 1, '1 minute');
    const due = (
      await ctx.database.db.execute<{ organisation_id: string }>(
        sql`select organisation_id from app_due_automation_runs(1000)`,
      )
    ).rows
      .map((r) => r.organisation_id)
      .filter((o) => o === busy.t.orgId || o === quiet.t.orgId);
    expect(due.filter((o) => o === busy.t.orgId)).toHaveLength(25);
    // The quiet organisation's run comes before the busy one's second.
    expect(due.indexOf(quiet.t.orgId)).toBeLessThan(2);
  });

  it('answers 409, not 500, when "Try again" races a new entry (AUD-215)', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await newAutomation(t, s);
    await saved(t, id, {
      graph: {
        start: 'na',
        nodes: [{ id: 'na', type: 'wait', config: { amount: 1, unit: 'hours' }, next: null }],
      },
    });
    await publish(t, id);
    const insertRun = (q: pg.Pool | pg.PoolClient, status: string) =>
      q.query<{ id: string }>(
        `insert into automation_runs (organisation_id, automation_id, contact_id, status, node_id, wake_at, finished_at)
         values ($1, $2, $3, $4, 'na', now() + interval '1 hour',
                 case when $4 = 'failed' then now() end)
         returning id`,
        [t.orgId, id, s.ann, status],
      );
    const failed = (await insertRun(ctx.owner, 'failed')).rows[0]!.id;
    // A new entry, not yet committed when "Try again" checks for one.
    const other = await ctx.owner.connect();
    try {
      await other.query('begin');
      await insertRun(other, 'waiting');
      const retry = t.api('POST', `/api/automations/${id}/runs/${failed}/retry`);
      await new Promise((r) => setTimeout(r, 300));
      await other.query('commit');
      const res = await retry;
      expect(res.statusCode, res.body).toBe(409);
      expect(res.json<{ error: { code: string } }>().error.code).toBe('RUN_STATE');
    } finally {
      other.release();
    }
    expect((await runsOf(id)).map((r) => r.status).sort()).toEqual(['failed', 'waiting']);
  });

  it('lets contacts leave when they unsubscribe, and keeps paused automations still', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const { id, email } = await welcomeSeries(t, s);
    await publish(t, id);
    const ned = await newSubscriber(t, s);
    const ola = await newSubscriber(t, s, 'ola@example.org');
    const bo = await newSubscriber(t, s, 'bo@example.org');
    const e = engine();
    await e.tick();
    // Bo's address bounces while waiting.
    await ctx.owner.query(`update contacts set email_status = 'bounced' where id = $1`, [bo]);
    // Ned unsubscribes while waiting.
    expect(
      (await t.api('DELETE', `/api/contacts/${ned}/subscriptions/${s.newsletter}`)).statusCode,
    ).toBe(204);
    // Pause: due runs wait.
    expect((await t.api('POST', `/api/automations/${id}/pause`)).statusCode).toBe(200);
    await wakeAll(id);
    expect((await e.tick()).runs).toBe(0);
    expect((await t.api('POST', `/api/automations/${id}/resume`)).statusCode).toBe(200);
    e.replyWith(() => ({ ok: true, status: 200 }));
    await e.tick();
    const runs = await runsOf(id);
    expect(runs.find((r) => r.contact_id === ned)).toEqual(
      expect.objectContaining({
        status: 'exited',
        reason: expect.stringMatching(/no longer subscribed/),
      }),
    );
    expect(runs.find((r) => r.contact_id === bo)).toEqual(
      expect.objectContaining({ status: 'exited', reason: expect.stringMatching(/bounced/) }),
    );
    expect(runs.find((r) => r.contact_id === ola)!.status).toBe('completed');
    // The emails they were sent stay send records of the automation.
    const recipients = await ctx.owner.query(
      'select run_id from campaign_recipients where campaign_id = $1',
      [email.campaignId],
    );
    expect(recipients.rowCount).toBe(3);
  });

  it('runs actions with the consent rules: never re-subscribes someone who unsubscribed', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const plan = await created(t, '/api/custom-fields', {
      label: 'Plan',
      key: 'plan',
      type: 'text',
    });
    const id = await newAutomation(t, s);
    await saved(t, id, {
      graph: {
        start: 'nsub',
        nodes: [
          {
            id: 'nsub',
            type: 'subscribe',
            config: { audienceId: s.partners, consentAttested: true },
            next: 'nfield',
          },
          {
            id: 'nfield',
            type: 'update_field',
            config: { field: plan, value: 'trial' },
            next: 'nname',
          },
          {
            id: 'nname',
            type: 'update_field',
            config: { field: 'first_name', value: 'Friend' },
            next: null,
          },
        ],
      },
    });
    await publish(t, id);
    const fresh = await newSubscriber(t, s, 'fresh@example.org');
    const gone = await newSubscriber(t, s, 'gone@example.org');
    const unconfirmed = await newSubscriber(t, s, 'unconfirmed@example.org');
    await ctx.owner.query(
      `insert into audience_memberships (organisation_id, audience_id, contact_id, status, source, status_changed_at)
       values ($1, $2, $3, 'pending', 'form', now())`,
      [t.orgId, s.partners, unconfirmed],
    );
    await ctx.owner.query(
      `insert into audience_memberships (organisation_id, audience_id, contact_id, status, source, status_changed_at, unsubscribed_at)
       values ($1, $2, $3, 'unsubscribed', 'manual', now(), now())`,
      [t.orgId, s.partners, gone],
    );
    await engine().tick();
    const member = async (c: string) =>
      (
        await ctx.owner.query<{ status: string; source: string }>(
          'select status, source from audience_memberships where contact_id = $1 and audience_id = $2',
          [c, s.partners],
        )
      ).rows[0];
    expect(await member(fresh)).toEqual({ status: 'subscribed', source: 'automation' });
    expect(await member(gone)).toEqual(expect.objectContaining({ status: 'unsubscribed' }));
    // Someone still to confirm double opt-in is not subscribed for them.
    expect(await member(unconfirmed)).toEqual({ status: 'pending', source: 'form' });
    const [row] = (
      await ctx.owner.query<{ first_name: string; attributes: Record<string, unknown> }>(
        'select first_name, attributes from contacts where id = $1',
        [fresh],
      )
    ).rows;
    expect(row).toEqual({ first_name: 'Friend', attributes: { [plan]: 'trial' } });
    const consent = await ctx.owner.query<{ metadata: Record<string, unknown> }>(
      `select metadata from contact_events where contact_id = $1 and kind = 'subscribed' and audience_id = $2`,
      [fresh, s.partners],
    );
    expect(consent.rows[0]!.metadata).toEqual(
      expect.objectContaining({ consent: 'attested_by_team_member', automationId: id }),
    );
    const runs = await runsOf(id);
    expect(runs.every((r) => r.status === 'completed')).toBe(true);
  });

  it('exits contacts whose step was removed by a newer version', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await newAutomation(t, s);
    const wait = (nid: string, next: string | null) => ({
      id: nid,
      type: 'wait',
      config: { amount: 1, unit: 'days' },
      next,
    });
    await saved(t, id, { graph: { start: 'na', nodes: [wait('na', 'nb'), wait('nb', null)] } });
    await publish(t, id);
    await newSubscriber(t, s);
    const e = engine();
    await e.tick();
    await saved(t, id, { graph: { start: 'nc', nodes: [wait('nc', null)] } });
    await publish(t, id);
    await wakeAll(id);
    await e.tick();
    const [run] = await runsOf(id);
    // Waited at "na" (still in no version): leaves with a reason.
    expect(run).toEqual(
      expect.objectContaining({ status: 'exited', reason: expect.stringMatching(/removed/) }),
    );
  });
});

// ---- Revising and deleting ------------------------------------------------------

describe('changing live automations', () => {
  it('revises a live email as a copy that replaces it on publish', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const { id, email } = await welcomeSeries(t, s);
    await publish(t, id);
    const res = await t.api('POST', `/api/automations/${id}/emails/${email.campaignId}/revise`);
    expect(res.statusCode, res.body).toBe(201);
    const copy = res.json<AutomationEmail>();
    expect(copy.status).toBe('draft');
    expect(copy.subject).toBe('Welcome, {{contact.first_name|there}}');
    const d = await detail(t, id);
    expect(d.unpublishedChanges).toBe(true);
    expect(JSON.stringify(d.graph)).toContain(copy.campaignId);
    // Revising the replaced email again would only pile up drafts (AUD-210).
    const count = async () =>
      (
        await ctx.owner.query<{ n: number }>(
          'select count(*)::int as n from campaigns where automation_id = $1',
          [id],
        )
      ).rows[0]!.n;
    const before = await count();
    const again = await t.api('POST', `/api/automations/${id}/emails/${email.campaignId}/revise`);
    expect(again.statusCode).toBe(409);
    expect(again.json<{ error: { code: string } }>().error.code).toBe('ALREADY_REVISED');
    expect(await count()).toBe(before);
    await publish(t, id);
    const rows = (
      await ctx.owner.query<{ id: string; status: string; automation_retired_at: Date | null }>(
        'select id, status, automation_retired_at from campaigns where automation_id = $1 order by created_at',
        [id],
      )
    ).rows;
    expect(rows).toEqual([
      expect.objectContaining({ id: email.campaignId, automation_retired_at: expect.any(Date) }),
      expect.objectContaining({
        id: copy.campaignId,
        status: 'sending',
        automation_retired_at: null,
      }),
    ]);
    // The retired email completes once it has nothing left to send.
    const outcome = await handleCampaignDelivery(deliveryDeps(), {
      organisationId: t.orgId,
      campaignId: email.campaignId,
    });
    expect(outcome.status).toBe('completed');
  });

  it('keeps "opened" checks for contacts waiting when the email was revised (AUD-207)', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const { id, email, tag } = await welcomeSeries(t, s);
    await publish(t, id);
    const ned = await newSubscriber(t, s);
    const e = engine();
    await e.tick();
    await ctx.owner.query(
      `update campaign_recipients set human_opened_at = now(), opened_at = now() where campaign_id = $1`,
      [email.campaignId],
    );
    // While Ned waits, the email is revised and republished: the step now names a copy.
    const res = await t.api('POST', `/api/automations/${id}/emails/${email.campaignId}/revise`);
    expect(res.statusCode, res.body).toBe(201);
    await publish(t, id);
    await wakeAll(id);
    await e.tick();
    const tags = await ctx.owner.query(
      'select 1 from contact_tags where contact_id = $1 and tag_id = $2',
      [ned, tag],
    );
    expect(tags.rowCount).toBe(1);
  });

  it('deletes a paused automation: unsent emails go, sent ones stop and stay as records', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const { id, email } = await welcomeSeries(t, s);
    const spare = await addEmail(t, id);
    await publish(t, id);
    await newSubscriber(t, s);
    await engine().tick();
    expect((await t.api('DELETE', `/api/automations/${id}`)).statusCode).toBe(409);
    await t.api('POST', `/api/automations/${id}/pause`);
    expect((await t.api('DELETE', `/api/automations/${id}`)).statusCode).toBe(204);
    const rows = (
      await ctx.owner.query<{ id: string; status: string; automation_id: string | null }>(
        'select id, status, automation_id from campaigns where id = any($1)',
        [[email.campaignId, spare.campaignId]],
      )
    ).rows;
    expect(rows).toEqual([{ id: email.campaignId, status: 'cancelled', automation_id: null }]);
    expect((await runsOf(id)).length).toBe(0);
  });
});

// ---- Sweep triggers ---------------------------------------------------------------

describe('date and campaign activity triggers', () => {
  it('starts yearly date automations once a day', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const birthday = await created(t, '/api/custom-fields', {
      label: 'Birthday',
      key: 'birthday',
      type: 'date',
    });
    const today = new Date();
    const md = today.toISOString().slice(5, 10);
    await t.api('PATCH', `/api/contacts/${s.ann}`, { attributes: { [birthday]: `1990-${md}` } });
    const other = md === '01-01' ? '02-02' : '01-01';
    await t.api('PATCH', `/api/contacts/${s.eve}`, { attributes: { [birthday]: `1985-${other}` } });
    const id = await newAutomation(t, s, { type: 'date', fieldId: birthday, yearly: true });
    await saved(t, id, {
      graph: {
        start: 'na',
        nodes: [{ id: 'na', type: 'wait', config: { amount: 1, unit: 'hours' }, next: null }],
      },
    });
    await publish(t, id);
    expect((await handleAutomationSweep(ctx.database.db)).started).toBe(1);
    expect((await runsOf(id)).map((r) => r.contact_id)).toEqual([s.ann]);
    expect((await handleAutomationSweep(ctx.database.db)).started).toBe(0);

    // Re-entry "once" (the default) still means once a year for a yearly trigger (AUD-206).
    const yearAgo = async (interval: string) => {
      await ctx.owner.query(
        `update automation_runs set status = 'completed', finished_at = now(),
                entered_at = now() - $2::interval
         where automation_id = $1`,
        [id, interval],
      );
      await ctx.owner.query('update automations set date_swept_on = null where id = $1', [id]);
    };
    await yearAgo('200 days');
    expect((await handleAutomationSweep(ctx.database.db)).started).toBe(0);
    await yearAgo('365 days');
    expect((await handleAutomationSweep(ctx.database.db)).started).toBe(1);
    expect((await runsOf(id)).map((r) => r.contact_id)).toEqual([s.ann, s.ann]);
  });

  it('keeps sweeping when one automation fails or a stored date is year 0000 (AUD-205)', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const birthday = await created(t, '/api/custom-fields', {
      label: 'Birthday',
      key: 'birthday',
      type: 'date',
    });
    const md = new Date().toISOString().slice(5, 10);
    // Contact writes refuse year 0000 ...
    expect(
      (await t.api('PATCH', `/api/contacts/${s.eve}`, { attributes: { [birthday]: `0000-${md}` } }))
        .statusCode,
    ).toBe(400);
    // ... but one stored earlier must not break the sweep (PostgreSQL has no year 0).
    await ctx.owner.query(
      `update contacts set attributes = jsonb_set(attributes, array[$2::text], to_jsonb($3::text))
       where id = $1`,
      [s.eve, birthday, `0000-${md}`],
    );
    await t.api('PATCH', `/api/contacts/${s.ann}`, { attributes: { [birthday]: `1990-${md}` } });
    const exact = await newAutomation(t, s, { type: 'date', fieldId: birthday, yearly: false });
    const broken = await newAutomation(t, s, { type: 'date', fieldId: birthday, yearly: true });
    const yearly = await newAutomation(t, s, { type: 'date', fieldId: birthday, yearly: true });
    for (const id of [exact, broken, yearly]) {
      await saved(t, id, {
        graph: {
          start: 'na',
          nodes: [{ id: 'na', type: 'wait', config: { amount: 1, unit: 'hours' }, next: null }],
        },
      });
      await publish(t, id);
    }
    // An automation whose stored trigger makes its query fail.
    await ctx.owner.query(
      `update automations set published_trigger = jsonb_set(published_trigger, '{offsetDays}', '"x"')
       where id = $1`,
      [broken],
    );
    const failed: string[] = [];
    const outcome = await handleAutomationSweep(ctx.database.db, (_err, c) =>
      failed.push(c.automationId),
    );
    expect(failed).toEqual([broken]);
    expect(outcome.errors).toBe(1);
    expect(await runsOf(exact)).toEqual([]);
    expect((await runsOf(yearly)).map((r) => r.contact_id).sort()).toEqual([s.ann, s.eve].sort());
  });

  it('starts when a campaign is opened after publishing', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const campaign = await created(t, '/api/campaigns', { name: 'News' });
    const id = await newAutomation(t, s, {
      type: 'campaign_activity',
      campaignId: campaign,
      action: 'opened',
    });
    await saved(t, id, {
      graph: {
        start: 'na',
        nodes: [{ id: 'na', type: 'wait', config: { amount: 1, unit: 'hours' }, next: null }],
      },
    });
    await publish(t, id);
    await ctx.owner.query(
      `insert into campaign_recipients (organisation_id, campaign_id, contact_id, status, human_opened_at)
       values ($1, $2, $3, 'sent', now() - interval '2 hours'), ($1, $2, $4, 'sent', now() - interval '90 seconds')`,
      [t.orgId, campaign, s.ann, s.eve],
    );
    // Published "now": earlier opens do not count.
    await ctx.owner.query(
      `update automations set activity_watermark = now() - interval '100 seconds'`,
    );
    expect((await handleAutomationSweep(ctx.database.db)).started).toBe(1);
    expect((await runsOf(id)).map((r) => r.contact_id)).toEqual([s.eve]);
    expect((await handleAutomationSweep(ctx.database.db)).started).toBe(0);
  });

  it('sweeps every automation, a page at a time, skipping those already swept today (AUD-214)', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const birthday = await created(t, '/api/custom-fields', {
      label: 'Birthday',
      key: 'birthday',
      type: 'date',
    });
    const md = new Date().toISOString().slice(5, 10);
    await t.api('PATCH', `/api/contacts/${s.ann}`, { attributes: { [birthday]: `1990-${md}` } });
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const id = await newAutomation(t, s, { type: 'date', fieldId: birthday, yearly: true });
      await saved(t, id, {
        graph: {
          start: 'na',
          nodes: [{ id: 'na', type: 'wait', config: { amount: 1, unit: 'hours' }, next: null }],
        },
      });
      await publish(t, id);
      ids.push(id);
    }
    const first = await handleAutomationSweep(ctx.database.db, undefined, { pageSize: 1 });
    expect(first).toEqual({ automations: 3, started: 3, errors: 0 });
    for (const id of ids) expect((await runsOf(id)).length).toBe(1);
    // Swept today: not listed again until tomorrow.
    const listed = await ctx.database.db.execute(
      sql`select * from app_swept_automations(null, 1000)`,
    );
    expect(listed.rows).toEqual([]);
    expect(await handleAutomationSweep(ctx.database.db, undefined, { pageSize: 1 })).toEqual({
      automations: 0,
      started: 0,
      errors: 0,
    });
  });

  describe('campaign activity watermark (AUD-209)', () => {
    const activityAutomation = async () => {
      const t = await tenant(ctx);
      const s = await seeded(t);
      const campaign = await created(t, '/api/campaigns', { name: 'News' });
      const id = await newAutomation(t, s, {
        type: 'campaign_activity',
        campaignId: campaign,
        action: 'opened',
      });
      await saved(t, id, {
        graph: {
          start: 'na',
          nodes: [{ id: 'na', type: 'wait', config: { amount: 1, unit: 'hours' }, next: null }],
        },
      });
      await publish(t, id);
      return { t, s, campaign, id };
    };
    const watermark = async (id: string) =>
      (
        await ctx.owner.query<{ w: string }>(
          'select activity_watermark::text as w from automations where id = $1',
          [id],
        )
      ).rows[0]!.w;
    const opened = (orgId: string, campaign: string, contact: string, ago: string) =>
      ctx.owner.query(
        `insert into campaign_recipients (organisation_id, campaign_id, contact_id, status, human_opened_at)
         values ($1, $2, $3, 'sent', now() - $4::interval)`,
        [orgId, campaign, contact, ago],
      );

    it('never moves back on the first sweep after publishing', async () => {
      const { id } = await activityAutomation();
      const published = await watermark(id);
      await handleAutomationSweep(ctx.database.db);
      const after = (
        await ctx.owner.query<{ ok: boolean }>(
          'select activity_watermark >= $2::timestamptz as ok from automations where id = $1',
          [id, published],
        )
      ).rows[0]!;
      expect(after.ok).toBe(true);
    });

    it('does not enrol for activity while paused', async () => {
      const { t, s, campaign, id } = await activityAutomation();
      expect((await t.api('POST', `/api/automations/${id}/pause`)).statusCode).toBe(200);
      // Paused an hour ago; Eve opened during the pause.
      await ctx.owner.query(
        `update automations set activity_watermark = now() - interval '1 hour' where id = $1`,
        [id],
      );
      await opened(t.orgId, campaign, s.eve, '90 seconds');
      expect((await t.api('POST', `/api/automations/${id}/resume`)).statusCode).toBe(200);
      await handleAutomationSweep(ctx.database.db);
      expect(await runsOf(id)).toEqual([]);
    });

    it("reads rows tied on a full batch's last timestamp again instead of skipping them", async () => {
      const { t, s, campaign, id } = await activityAutomation();
      // 4,999 opens at one time, then 3 at a later one: a batch of 5,000 ends inside the tie.
      await ctx.owner.query(
        `with c as (
           insert into contacts (organisation_id, email)
           select $1, 'tie' || g || '@example.org' from generate_series(1, 5002) g
           returning id, substring(email from 'tie([0-9]+)@')::int as n
         ), m as (
           insert into audience_memberships (organisation_id, audience_id, contact_id, status, source)
           select $1, $2, id, 'subscribed', 'manual' from c
         )
         insert into campaign_recipients (organisation_id, campaign_id, contact_id, status, human_opened_at)
         select $1, $3, id, 'sent',
                case when n <= 4999 then now() - interval '10 minutes'
                     else now() - interval '5 minutes' end
         from c`,
        [t.orgId, s.newsletter, campaign],
      );
      await ctx.owner.query(
        `update automations set activity_watermark = now() - interval '1 hour' where id = $1`,
        [id],
      );
      expect((await handleAutomationSweep(ctx.database.db)).started).toBe(5000);
      expect((await handleAutomationSweep(ctx.database.db)).started).toBe(2);
      expect((await handleAutomationSweep(ctx.database.db)).started).toBe(0);
      expect((await runsOf(id)).length).toBe(5002);
    });
  });
});
