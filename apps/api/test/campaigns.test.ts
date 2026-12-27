import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type CampaignCheck,
  type CampaignSummary,
  type DesignDetail,
  type DesignSummary,
  type EmailDocument,
} from '@mailora/shared';
import { sql } from 'drizzle-orm';
import { handleCampaignDispatch, handleCampaignTestEmail } from '../src/jobs/campaigns.js';
import { QUEUES, type CampaignDispatchJob, type CampaignTestEmailJob } from '../src/jobs/queue.js';
import { transactionExecutor } from '../src/jobs/tx-executor.js';
import { withTenant } from '../src/db/tenant.js';
import { failStalledCampaigns, purgeOldCampaignTestSends } from '../src/jobs/session-cleanup.js';
import type { Mailer } from '../src/mail/mailer.js';
import {
  MemoryMailer,
  ORIGIN,
  createTestContext,
  resetDatabase,
  type TestContext,
} from './helpers.js';
import { memberWithRole, tenant, type Tenant } from './tenant-helpers.js';
import { campaignFixtures } from './campaign-fixtures.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx.close());
beforeEach(async () => resetDatabase(ctx.owner));

const { sendableDocument, created, contact, seeded, readyCampaign, detail } = campaignFixtures(
  () => ctx,
);

async function check(t: Tenant, id: string) {
  const res = await t.api('GET', `/api/campaigns/${id}/check`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json<CampaignCheck>();
}
const codes = (c: CampaignCheck) => c.issues.map((i) => `${i.severity}:${i.code}`);

async function dispatchJobs(): Promise<CampaignDispatchJob[]> {
  const rows = await ctx.owner.query<{ data: CampaignDispatchJob }>(
    `select data from pgboss.job where name = $1 order by created_on`,
    [QUEUES.campaignDispatch.name],
  );
  return rows.rows.map((r) => r.data);
}

describe('creating and editing campaigns', () => {
  it('creates campaigns with their own email, kept out of email designs', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const fromDesign = await created(t, '/api/campaigns', {
      name: 'From a design',
      source: { type: 'design', id: s.design },
    });
    const fromLibrary = await created(t, '/api/campaigns', {
      name: 'From the library',
      source: { type: 'library', key: 'monthly-newsletter' },
    });
    await created(t, '/api/campaigns', { name: 'Blank' });

    const d = await detail(t, fromDesign);
    expect(d).toMatchObject({ status: 'draft', name: 'From a design', audience: null });
    const email = (await t.api('GET', `/api/designs/${d.designId}`)).json<DesignDetail>();
    expect(email.kind).toBe('campaign');
    expect(email.campaign).toMatchObject({ id: fromDesign, status: 'draft', editable: true });
    expect(email.document).toEqual(sendableDocument());
    expect((await detail(t, fromLibrary)).name).toBe('From the library');

    // Campaign emails are not listed with designs or templates.
    const designs = (await t.api('GET', '/api/designs')).json<{ designs: DesignSummary[] }>();
    expect(designs.designs.map((x) => x.name)).toEqual(['Ready']);
    const list = (await t.api('GET', '/api/campaigns')).json<{ campaigns: CampaignSummary[] }>();
    expect(list.campaigns).toHaveLength(3);

    // A template from another organisation, or an unknown library key, is refused.
    const other = await tenant(ctx, 'Bob');
    const theirs = await created(other, '/api/designs', { name: 'Theirs' });
    for (const source of [
      { type: 'design', id: theirs },
      { type: 'library', key: 'no-such-template' },
    ]) {
      const res = await t.api('POST', '/api/campaigns', { name: 'X', source });
      expect(res.statusCode).toBe(400);
    }
  });

  it('saves settings, keeps the email named after the campaign and stores preview text in it', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await readyCampaign(t, s);
    const before = await detail(t, id);
    const email = (await t.api('GET', `/api/designs/${before.designId}`)).json<DesignDetail>();

    const res = await t.api('PATCH', `/api/campaigns/${id}`, {
      name: 'April news',
      preheader: 'What is new this month',
      excludeAudienceIds: [s.partners],
    });
    expect(res.statusCode, res.body).toBe(204);
    const after = await detail(t, id);
    expect(after).toMatchObject({
      name: 'April news',
      preheader: 'What is new this month',
      excludeAudienceIds: [s.partners],
      fromEmail: 'news@alice.example',
    });
    const emailAfter = (await t.api('GET', `/api/designs/${before.designId}`)).json<DesignDetail>();
    expect(emailAfter.name).toBe('April news');
    expect(emailAfter.document.settings.preheader).toBe('What is new this month');
    // A new revision: an open builder reloads instead of overwriting.
    expect(emailAfter.revision).toBe(email.revision + 1);
    const stale = await t.api('PUT', `/api/designs/${before.designId}`, {
      revision: email.revision,
      document: sendableDocument(),
    });
    expect(stale.statusCode).toBe(409);
    // The builder cannot rename it separately.
    const rename = await t.api('PUT', `/api/designs/${before.designId}`, {
      revision: emailAfter.revision,
      name: 'Other name',
    });
    expect(rename.json().error.code).toBe('CAMPAIGN_NAME');

    // Settings are validated, and ids must belong to the organisation.
    const other = await tenant(ctx, 'Bob');
    const theirAudience = await created(other, '/api/audiences', { name: 'Theirs' });
    for (const body of [
      { fromEmail: 'not an address' },
      { audienceId: theirAudience },
      { excludeAudienceIds: [s.newsletter] },
      { subject: 'line\nbreak' },
    ]) {
      const bad = await t.api('PATCH', `/api/campaigns/${id}`, body);
      expect(bad.statusCode, JSON.stringify(body)).toBe(400);
    }
    // The campaign's email cannot be deleted on its own.
    const del = await t.api('DELETE', `/api/designs/${before.designId}`);
    expect(del.json().error.code).toBe('CAMPAIGN_EMAIL');
  });
});

describe('campaign checks', () => {
  it('reports missing details and blocks free mail senders and missing unsubscribe links', async () => {
    const t = await tenant(ctx);
    const id = await created(t, '/api/campaigns', { name: 'Empty' });
    const empty = await check(t, id);
    expect(empty.ready).toBe(false);
    expect(codes(empty)).toEqual(
      expect.arrayContaining([
        'error:SENDER_NAME_MISSING',
        'error:SENDER_EMAIL_MISSING',
        'error:SUBJECT_MISSING',
        'error:AUDIENCE_MISSING',
        'error:LINK_MISSING',
      ]),
    );
    expect(empty.recipients).toBeNull();

    const d = await detail(t, id);
    const email = (await t.api('GET', `/api/designs/${d.designId}`)).json<DesignDetail>();
    const noFooter = sendableDocument();
    noFooter.rows = noFooter.rows.filter((r) => r.id !== 'row-footer');
    await t.api('PUT', `/api/designs/${d.designId}`, {
      revision: email.revision,
      document: noFooter,
    });
    await t.api('PATCH', `/api/campaigns/${id}`, {
      fromName: 'Alice',
      fromEmail: 'alice@gmail.com',
      subject: `Hi {{contact.nickname}} ${'x'.repeat(90)}`,
    });
    const c = await check(t, id);
    expect(codes(c)).toEqual(
      expect.arrayContaining([
        'error:SENDER_FREE_MAIL',
        'error:MERGE_TAG_UNKNOWN',
        'warning:SUBJECT_LONG',
        'error:UNSUBSCRIBE_MISSING',
        'warning:FOOTER_SENDER_MISSING',
      ]),
    );
    // Errors come first.
    const severities = c.issues.map((i) => i.severity);
    expect(severities.indexOf('warning')).toBeGreaterThan(severities.lastIndexOf('error'));
  });

  it('counts only subscribed, deliverable, unsuppressed and unexcluded contacts', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await readyCampaign(t, s);
    let c = await check(t, id);
    expect(c.ready, JSON.stringify(c.issues)).toBe(true);
    expect(codes(c)).toEqual(['info:PREHEADER_MISSING']);
    // ann and eve; ben is pending, cat suppressed, dan unsubscribed.
    expect(c).toMatchObject({ recipients: 2, leftOut: 3 });

    // An address on the suppression list stays out even after its contact is re-added.
    await t.api('DELETE', `/api/contacts/${s.ann}`);
    await ctx.owner.query(
      `insert into suppressed_addresses (organisation_id, email_hash, reason)
       values ($1, encode(sha256(convert_to('ann@example.org', 'UTF8')), 'hex'), 'unsubscribed')
       on conflict do nothing`,
      [t.orgId],
    );
    await contact(t, 'ann@example.org', [{ audienceId: s.newsletter, status: 'subscribed' }]);
    c = await check(t, id);
    expect(c.recipients).toBe(1);

    // Exclusions: an audience, then a segment.
    await t.api('PATCH', `/api/campaigns/${id}`, { excludeAudienceIds: [s.partners] });
    c = await check(t, id);
    expect(c.recipients).toBe(0);
    expect(codes(c)).toContain('error:NO_RECIPIENTS');
    const netSegment = await created(t, '/api/segments', {
      name: 'Dot net',
      definition: {
        match: 'all',
        groups: [{ match: 'all', conditions: [{ kind: 'email', op: 'ends_with', value: '.net' }] }],
      },
    });
    await t.api('PATCH', `/api/campaigns/${id}`, { excludeAudienceIds: [] });
    expect((await check(t, id)).recipients).toBe(1);
    await t.api('PATCH', `/api/campaigns/${id}`, { segmentId: netSegment });
    expect((await check(t, id)).recipients).toBe(1);
    await t.api('PATCH', `/api/campaigns/${id}`, {
      segmentId: null,
      excludeSegmentIds: [netSegment],
    });
    expect((await check(t, id)).recipients).toBe(0);

    // A deleted segment is a problem, never silently dropped.
    await t.api('DELETE', `/api/segments/${netSegment}`);
    c = await check(t, id);
    expect(codes(c)).toContain('error:SEGMENT_MISSING');
    expect(c.recipients).toBeNull();
  });
});

describe('scheduling and dispatch', () => {
  it('schedules only ready campaigns with the confirmed count, and locks them', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const blank = await created(t, '/api/campaigns', { name: 'Blank' });
    const notReady = await t.api('POST', `/api/campaigns/${blank}/schedule`, {
      sendAt: 'now',
      confirmRecipients: 1,
    });
    expect(notReady.statusCode).toBe(409);
    expect(notReady.json().error.code).toBe('CAMPAIGN_NOT_READY');

    const id = await readyCampaign(t, s);
    const changed = await t.api('POST', `/api/campaigns/${id}/schedule`, {
      sendAt: 'now',
      confirmRecipients: 3,
    });
    expect(changed.json().error.code).toBe('RECIPIENTS_CHANGED');
    const past = await t.api('POST', `/api/campaigns/${id}/schedule`, {
      sendAt: new Date(Date.now() - 3600_000).toISOString(),
      confirmRecipients: 2,
    });
    expect(past.statusCode).toBe(400);

    const sendAt = new Date(Date.now() + 3600_000);
    const res = await t.api('POST', `/api/campaigns/${id}/schedule`, {
      sendAt: sendAt.toISOString(),
      confirmRecipients: 2,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(await dispatchJobs()).toEqual([
      { organisationId: t.orgId, campaignId: id, scheduledAt: sendAt.toISOString() },
    ]);
    const start = await ctx.owner.query<{ start_after: Date }>(
      `select start_after from pgboss.job where name = $1`,
      [QUEUES.campaignDispatch.name],
    );
    expect(Math.abs(start.rows[0]!.start_after.getTime() - sendAt.getTime())).toBeLessThan(1000);

    // Scheduled: settings and email are locked.
    const d = await detail(t, id);
    expect(d.status).toBe('scheduled');
    expect((await t.api('PATCH', `/api/campaigns/${id}`, { subject: 'New' })).statusCode).toBe(409);
    const email = (await t.api('GET', `/api/designs/${d.designId}`)).json<DesignDetail>();
    expect(email.campaign?.editable).toBe(false);
    const save = await t.api('PUT', `/api/designs/${d.designId}`, {
      revision: email.revision,
      document: sendableDocument(),
    });
    expect(save.json().error.code).toBe('CAMPAIGN_LOCKED');
    expect((await t.api('DELETE', `/api/campaigns/${id}`)).statusCode).toBe(409);
    expect((await t.api('POST', `/api/campaigns/${id}/archive`)).statusCode).toBe(409);

    // Unscheduling makes it a draft again, and leaves the old job inert.
    expect((await t.api('POST', `/api/campaigns/${id}/unschedule`)).statusCode).toBe(204);
    expect((await detail(t, id)).status).toBe('draft');
    const stale = await handleCampaignDispatch(ctx.database.db, (await dispatchJobs())[0]!);
    expect(stale.status).toBe('skipped');
    const audit = await ctx.owner.query<{ action: string }>(
      `select action from audit_logs where organisation_id = $1 and action like 'campaign.%schedul%' order by created_at`,
      [t.orgId],
    );
    expect(audit.rows.map((r) => r.action)).toEqual(['campaign.scheduled', 'campaign.unscheduled']);
  });

  it('freezes recipients and the email when queued, and fails with a reason if no longer sendable', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await readyCampaign(t, s);
    await t.api('POST', `/api/campaigns/${id}/schedule`, { sendAt: 'now', confirmRecipients: 2 });
    const [job] = await dispatchJobs();
    expect(await handleCampaignDispatch(ctx.database.db, job!)).toEqual({
      status: 'queued',
      recipients: 2,
    });
    expect(await handleCampaignDispatch(ctx.database.db, job!)).toMatchObject({
      status: 'skipped',
    });
    const d = await detail(t, id);
    expect(d).toMatchObject({ status: 'queued', recipientCount: 2 });
    const frozen = await ctx.owner.query<{ contact_id: string; sent: EmailDocument }>(
      `select r.contact_id, c.sent_document as sent from campaign_recipients r
       join campaigns c on c.id = r.campaign_id where r.campaign_id = $1 order by r.contact_id`,
      [id],
    );
    expect(frozen.rows.map((r) => r.contact_id).sort()).toEqual([s.ann, s.eve].sort());
    expect(frozen.rows[0]!.sent).toEqual(sendableDocument());
    // A deleted contact keeps its row, with the contact cleared, so the
    // campaign's results stay complete (AUD-145); delivery skips it.
    await t.api('DELETE', `/api/contacts/${s.eve}`);
    const left = await ctx.owner.query<{ contact_id: string | null }>(
      `select contact_id from campaign_recipients where campaign_id = $1 order by contact_id nulls last`,
      [id],
    );
    expect(left.rows.map((r) => r.contact_id)).toEqual([s.ann, null]);

    // Cancel a queued campaign; then it can be deleted with its email.
    expect((await t.api('POST', `/api/campaigns/${id}/cancel`)).statusCode).toBe(204);
    expect((await detail(t, id)).status).toBe('cancelled');
    expect((await t.api('DELETE', `/api/campaigns/${id}`)).statusCode).toBe(204);
    const gone = await ctx.owner.query(`select 1 from email_designs where id = $1`, [d.designId]);
    expect(gone.rowCount).toBe(0);

    // Scheduled, then everyone unsubscribes: it fails with the reason.
    const second = await readyCampaign(t, s);
    await t.api('POST', `/api/campaigns/${second}/schedule`, {
      sendAt: 'now',
      confirmRecipients: 1,
    });
    await ctx.owner.query(
      `update audience_memberships set status = 'unsubscribed' where audience_id = $1`,
      [s.newsletter],
    );
    const jobs = await dispatchJobs();
    const outcome = await handleCampaignDispatch(ctx.database.db, jobs[jobs.length - 1]!);
    expect(outcome.status).toBe('failed');
    const failed = await detail(t, second);
    expect(failed.status).toBe('failed');
    expect(failed.failureReason).toBe('Not sent: nobody matched when it was time to send.');
  });

  it('writes the job only if the transaction commits', async () => {
    const t = await tenant(ctx);
    const before = (await dispatchJobs()).length;
    await expect(
      withTenant(ctx.database.db, { organisationId: t.orgId, userId: null }, async (tx) => {
        await ctx.jobs.send(
          QUEUES.campaignDispatch.name,
          { organisationId: t.orgId, campaignId: t.orgId, scheduledAt: 'x' },
          { db: transactionExecutor(tx) },
        );
        expect(
          (
            await tx.execute(
              sql`select count(*)::int as n from pgboss.job where name = 'campaigns.dispatch'`,
            )
          ).rows[0],
        ).toEqual({ n: before + 1 });
        throw new Error('roll back');
      }),
    ).rejects.toThrow('roll back');
    expect(await dispatchJobs()).toHaveLength(before);
  });
});

describe('test emails', () => {
  it('sends personalised tests only to members, within an hourly limit', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await readyCampaign(t, s);
    const other = await tenant(ctx, 'Bob');
    const stranger = await t.api('POST', `/api/campaigns/${id}/test`, { userIds: [other.userId] });
    expect(stranger.statusCode).toBe(400);

    const res = await t.api('POST', `/api/campaigns/${id}/test`, { userIds: [t.userId] });
    expect(res.statusCode, res.body).toBe(202);
    expect(res.json()).toEqual({ sent: 1, remaining: 29 });
    const jobs = await ctx.owner.query<{ data: CampaignTestEmailJob }>(
      `select data from pgboss.job where name = $1`,
      [QUEUES.campaignTestEmail.name],
    );
    // Ids only in the queue.
    expect(Object.keys(jobs.rows[0]!.data).sort()).toEqual(['organisationId', 'testSendId']);

    const mailer = new MemoryMailer();
    expect(
      await handleCampaignTestEmail(
        { db: ctx.database.db, mailer, appOrigin: ORIGIN },
        jobs.rows[0]!.data,
      ),
    ).toEqual({ sent: 1, failed: 0 });
    const email = mailer.last(t.email);
    expect(email.subject).toBe('[Test] Hello Alice');
    expect(email.html).toContain('Hello Alice');
    expect(email.html).toContain(`${ORIGIN}/unsubscribe/test`);
    expect(email.html).toContain('Alice Org');
    // Sent: the stored content is gone, and a retry sends nothing.
    const row = await ctx.owner.query(
      `select status, html, text, merge from campaign_test_sends where id = $1`,
      [jobs.rows[0]!.data.testSendId],
    );
    expect(row.rows[0]).toEqual({ status: 'sent', html: null, text: null, merge: null });
    expect(
      await handleCampaignTestEmail(
        { db: ctx.database.db, mailer, appOrigin: ORIGIN },
        jobs.rows[0]!.data,
      ),
    ).toEqual({ skipped: 'already sent or removed' });

    await ctx.owner.query(
      `insert into campaign_test_sends (organisation_id, campaign_id, user_ids, subject)
       select $1, $2, array[$3::uuid], 's' from generate_series(1, 29)`,
      [t.orgId, id, t.userId],
    );
    const limited = await t.api('POST', `/api/campaigns/${id}/test`, { userIds: [t.userId] });
    expect(limited.statusCode).toBe(429);
    expect(limited.json().error.code).toBe('TEST_LIMIT');
  });
});

describe('review fixes (slice 12)', () => {
  it('fails campaigns left scheduled long after their time, with a reason', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await readyCampaign(t, s);
    const due = await readyCampaign(t, s);
    for (const c of [id, due]) {
      const { recipients } = await check(t, c);
      const res = await t.api('POST', `/api/campaigns/${c}/schedule`, {
        sendAt: 'now',
        confirmRecipients: recipients,
      });
      expect(res.statusCode, res.body).toBe(200);
    }
    // One dispatch never completed three hours ago; the other is just due.
    await ctx.owner.query(
      `update campaigns set scheduled_at = now() - interval '3 hours' where id = $1`,
      [id],
    );
    expect(await failStalledCampaigns(ctx.database.db)).toBe(1);
    const stalled = await detail(t, id);
    expect(stalled.status).toBe('failed');
    expect(stalled.failureReason).toMatch(/could not be prepared/);
    expect((await detail(t, due)).status).toBe('scheduled');
    const audit = await ctx.owner.query(
      `select organisation_id, action from audit_logs where target_id = $1 and action = 'campaign.failed'`,
      [id],
    );
    expect(audit.rows).toEqual([{ organisation_id: t.orgId, action: 'campaign.failed' }]);
    // Its job, if it ever runs, does nothing.
    const jobs = await dispatchJobs();
    for (const job of jobs.filter((j) => j.campaignId === id)) {
      expect((await handleCampaignDispatch(ctx.database.db, job)).status).toBe('skipped');
    }
  });

  it('sends a test at most once, and clears its content when sending fails', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await readyCampaign(t, s);
    const res = await t.api('POST', `/api/campaigns/${id}/test`, { userIds: [t.userId] });
    expect(res.statusCode, res.body).toBe(202);
    const job = (
      await ctx.owner.query<{ data: CampaignTestEmailJob }>(
        `select data from pgboss.job where name = $1`,
        [QUEUES.campaignTestEmail.name],
      )
    ).rows[0]!.data;
    const errors: unknown[] = [];
    const broken: Mailer = {
      send: () => Promise.reject(new Error('SMTP refused someone@example.com')),
    } as unknown as Mailer;
    expect(
      await handleCampaignTestEmail(
        {
          db: ctx.database.db,
          mailer: broken,
          appOrigin: ORIGIN,
          onSendError: (e) => errors.push(e),
        },
        job,
      ),
    ).toEqual({ sent: 0, failed: 1 });
    expect(errors).toHaveLength(1);
    const row = await ctx.owner.query(
      `select status, html, text, merge from campaign_test_sends where id = $1`,
      [job.testSendId],
    );
    expect(row.rows[0]).toEqual({ status: 'failed', html: null, text: null, merge: null });
    // A retry does not send it again.
    const mailer = new MemoryMailer();
    expect(
      await handleCampaignTestEmail({ db: ctx.database.db, mailer, appOrigin: ORIGIN }, job),
    ).toEqual({ skipped: 'already sent or removed' });
    expect(mailer.sent).toHaveLength(0);
  });

  it('clears stalled test sends after an hour and deletes test sends after a week', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await readyCampaign(t, s);
    const insert = (status: string, age: string) =>
      ctx.owner.query<{ id: string }>(
        `insert into campaign_test_sends
           (organisation_id, campaign_id, user_ids, subject, html, text, merge, status, created_at)
         values ($1, $2, array[$3::uuid], 's', '<p>x</p>', 'x', '{}'::jsonb, $4, now() - $5::interval)
         returning id`,
        [t.orgId, id, t.userId, status, age],
      );
    const fresh = (await insert('queued', '5 minutes')).rows[0]!.id;
    const stuck = (await insert('sending', '2 hours')).rows[0]!.id;
    const waiting = (await insert('queued', '2 hours')).rows[0]!.id;
    await insert('sent', '8 days');
    expect(await purgeOldCampaignTestSends(ctx.database.db)).toBe(1);
    const rows = await ctx.owner.query<{ id: string; status: string; html: string | null }>(
      `select id, status, html from campaign_test_sends`,
    );
    const byId = new Map(rows.rows.map((r) => [r.id, r]));
    expect(rows.rows).toHaveLength(3);
    expect(byId.get(fresh)).toMatchObject({ status: 'queued', html: '<p>x</p>' });
    expect(byId.get(stuck)).toMatchObject({ status: 'failed', html: null });
    expect(byId.get(waiting)).toMatchObject({ status: 'failed', html: null });
  });

  it("deletes an organisation with campaigns, but never a campaign's email on its own", async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await readyCampaign(t, s);
    const { designId } = await detail(t, id);
    await expect(
      ctx.owner.query(`delete from email_designs where id = $1`, [designId]),
    ).rejects.toThrow(/campaigns_design_fk/);
    await ctx.owner.query(`delete from organisations where id = $1`, [t.orgId]);
    const left = await ctx.owner.query(`select count(*)::int as n from campaigns`);
    expect(left.rows[0]).toEqual({ n: 0 });
  });

  it("ignores an earlier schedule's job after the campaign is rescheduled", async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await readyCampaign(t, s);
    const schedule = async () => {
      const { recipients } = await check(t, id);
      const res = await t.api('POST', `/api/campaigns/${id}/schedule`, {
        sendAt: 'now',
        confirmRecipients: recipients,
      });
      expect(res.statusCode, res.body).toBe(200);
    };
    await schedule();
    expect((await t.api('POST', `/api/campaigns/${id}/unschedule`)).statusCode).toBe(204);
    await new Promise((r) => setTimeout(r, 5));
    await schedule();
    const [first, second] = await dispatchJobs();
    expect(first!.scheduledAt).not.toBe(second!.scheduledAt);
    // Still scheduled, but for another time: the first job does nothing.
    expect((await handleCampaignDispatch(ctx.database.db, first!)).status).toBe('skipped');
    expect((await detail(t, id)).status).toBe('scheduled');
    expect((await handleCampaignDispatch(ctx.database.db, second!)).status).toBe('queued');
  });

  it('keeps contacts for whom an excluded segment is unknown (an empty field)', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await readyCampaign(t, s);
    const seats = await created(t, '/api/custom-fields', {
      label: 'Seats',
      key: 'seats',
      type: 'number',
    });
    await created(t, '/api/contacts', {
      email: 'fay@example.org',
      attributes: { [seats]: 40 },
      subscriptions: [{ audienceId: s.newsletter, status: 'subscribed' }],
      consentAttested: true,
    });
    expect((await check(t, id)).recipients).toBe(3);
    const big = await created(t, '/api/segments', {
      name: 'Big accounts',
      definition: {
        match: 'all',
        groups: [
          { match: 'all', conditions: [{ kind: 'field', fieldId: seats, op: 'gt', value: 10 }] },
        ],
      },
    });
    await t.api('PATCH', `/api/campaigns/${id}`, { excludeSegmentIds: [big] });
    // Only fay is left out: ann and eve have no seats, so "more than 10" is unknown.
    expect((await check(t, id)).recipients).toBe(2);
  });

  it('refuses free-mail senders on subdomains too', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await readyCampaign(t, s);
    await t.api('PATCH', `/api/campaigns/${id}`, { fromEmail: 'me@mail.gmail.com' });
    expect(codes(await check(t, id))).toContain('error:SENDER_FREE_MAIL');
  });
});

describe('access', () => {
  it('keeps campaigns inside the organisation', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await readyCampaign(t, s);
    const d = await detail(t, id);
    const other = await tenant(ctx, 'Bob');
    for (const [method, url, body] of [
      ['GET', `/api/campaigns/${id}`, undefined],
      ['GET', `/api/campaigns/${id}/check`, undefined],
      ['PATCH', `/api/campaigns/${id}`, { subject: 'x' }],
      ['POST', `/api/campaigns/${id}/schedule`, { sendAt: 'now', confirmRecipients: 2 }],
      ['POST', `/api/campaigns/${id}/duplicate`, {}],
      ['DELETE', `/api/campaigns/${id}`, undefined],
      ['GET', `/api/designs/${d.designId}`, undefined],
    ] as const) {
      expect((await other.api(method, url, body)).statusCode, `${method} ${url}`).toBe(404);
    }
    expect(
      (await other.api('GET', '/api/campaigns')).json<{ campaigns: unknown[] }>().campaigns,
    ).toEqual([]);
    const rls = await withTenant(
      ctx.database.db,
      { organisationId: other.orgId, userId: null },
      (tx) =>
        tx.execute(sql`select
          (select count(*) from campaigns)::int as campaigns,
          (select count(*) from campaign_test_sends)::int as tests`),
    );
    expect(rls.rows[0]).toEqual({ campaigns: 0, tests: 0 });
  });

  it('lets campaign managers send, designers and analysts only read', async () => {
    const { owner, api: manager } = await memberWithRole(ctx, 'campaign_manager');
    const s = await seeded(owner);
    const id = await readyCampaign(owner, s);
    const d = await detail(owner, id);
    expect(
      (
        await manager('POST', `/api/campaigns/${id}/schedule`, {
          sendAt: 'now',
          confirmRecipients: 2,
        })
      ).statusCode,
    ).toBe(200);
    await manager('POST', `/api/campaigns/${id}/unschedule`);

    for (const role of ['designer', 'analyst'] as const) {
      const { owner: o, api } = await memberWithRole(ctx, role);
      const s2 = await seeded(o);
      const cid = await readyCampaign(o, s2);
      const cd = await detail(o, cid);
      expect((await api('GET', `/api/campaigns/${cid}/check`)).statusCode).toBe(200);
      expect((await api('POST', '/api/campaigns', { name: 'X' })).statusCode).toBe(403);
      expect((await api('PATCH', `/api/campaigns/${cid}`, { subject: 'x' })).statusCode).toBe(403);
      expect(
        (
          await api('POST', `/api/campaigns/${cid}/schedule`, {
            sendAt: 'now',
            confirmRecipients: 2,
          })
        ).statusCode,
      ).toBe(403);
      const email = (await api('GET', `/api/designs/${cd.designId}`)).json<DesignDetail>();
      // Designers may edit designs, but not a campaign's email.
      const save = await api('PUT', `/api/designs/${cd.designId}`, {
        revision: email.revision,
        document: sendableDocument(),
      });
      expect(save.statusCode, role).toBe(403);
    }
    expect(d.status).toBe('draft');
  });
});

describe('conditional rows in test emails (ADR-0026)', () => {
  it('shows a member every conditional row, without markers', async () => {
    const t = await tenant(ctx, 'Alice');
    const s = await seeded(t);
    const doc = sendableDocument();
    doc.rows[0]!.showIf = {
      match: 'all',
      rules: [{ field: 'contact.first_name', op: 'is', value: 'nobody' }],
    };
    const design = await created(t, '/api/designs', { name: 'Conditional', document: doc });
    const id = await readyCampaign(t, { ...s, design });
    expect(
      (await t.api('POST', `/api/campaigns/${id}/test`, { userIds: [t.userId] })).statusCode,
    ).toBe(202);
    const jobs = await ctx.owner.query<{ data: CampaignTestEmailJob }>(
      `select data from pgboss.job where name = $1`,
      [QUEUES.campaignTestEmail.name],
    );
    const mailer = new MemoryMailer();
    await handleCampaignTestEmail(
      { db: ctx.database.db, mailer, appOrigin: ORIGIN },
      jobs.rows[0]!.data,
    );
    const email = mailer.last(t.email);
    const firstRowText = JSON.stringify(doc.rows[0]).match(/"text":"([^"{}]{6,})"/)![1]!;
    expect(email.html).toContain(firstRowText);
    expect(`${email.html}${email.text}`).not.toMatch(/\{\{mlr-/);
  });
});
