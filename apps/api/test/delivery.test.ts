import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type {
  EmailDocument,
  CampaignDetail,
  CampaignRecipientPage,
  DeliverabilityOverview,
  UnsubscribeInfo,
} from '@mailora/shared';
import { handleCampaignDispatch } from '../src/jobs/campaigns.js';
import {
  handleCampaignDelivery,
  type CampaignDeliveryJob,
  type DeliveryDeps,
  type DeliverySettings,
} from '../src/jobs/delivery.js';
import { QUEUES, type CampaignDispatchJob } from '../src/jobs/queue.js';
import { campaignsInDelivery, campaignsWithDeliveryJob } from '../src/jobs/session-cleanup.js';
import { transactionExecutor } from '../src/jobs/tx-executor.js';
import {
  createMemoryProvider,
  type DeliveryMessage,
  type SendOutcome,
} from '../src/delivery/providers.js';
import { verifyUnsubscribeToken } from '../src/delivery/unsubscribe-token.js';
import { emailHash } from '../src/modules/contacts/service.js';
import { campaignFixtures, type Seeded } from './campaign-fixtures.js';
import { handleBounceMailboxPoll, type BounceMailbox } from '../src/jobs/bounce-mailbox.js';
import type { MimeNode } from '../src/delivery/dsn.js';
import { bounceReturnPath } from '../src/delivery/bounce-address.js';
import { testSecretBox } from './domain-fixtures.js';
import { ORIGIN, createTestContext, resetDatabase, type TestContext } from './helpers.js';
import { TEST_TOPIC, createSnsSigner, sesEvent } from './sns-signer.js';
import { memberWithRole, tenant, type Tenant } from './tenant-helpers.js';

const signer = createSnsSigner();
const confirmed: string[] = [];

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext(
    { SES_SNS_TOPIC_ARNS: TEST_TOPIC },
    {
      webhooks: {
        certificates: async () => signer.certificate,
        confirmSubscription: async (url) => {
          confirmed.push(url);
        },
      },
    },
  );
});
afterAll(async () => ctx.close());
beforeEach(async () => resetDatabase(ctx.owner));

const { contact, seeded, readyCampaign, detail } = campaignFixtures(() => ctx);

/** Schedule now and run the dispatch job (which queues the delivery job). */
async function queued(t: Tenant, s: Seeded, confirmRecipients: number) {
  const id = await readyCampaign(t, s);
  const res = await t.api('POST', `/api/campaigns/${id}/schedule`, {
    sendAt: 'now',
    confirmRecipients,
  });
  expect(res.statusCode, res.body).toBe(200);
  const jobs = await ctx.owner.query<{ data: CampaignDispatchJob }>(
    `select data from pgboss.job where name = $1 and data->>'campaignId' = $2`,
    [QUEUES.campaignDispatch.name, id],
  );
  const outcome = await handleCampaignDispatch(
    ctx.database.db,
    jobs.rows[0]!.data,
    async (tx, job) => {
      await ctx.jobs.send(QUEUES.campaignDelivery.name, job, {
        singletonKey: job.campaignId,
        db: transactionExecutor(tx),
      });
    },
  );
  expect(outcome.status).toBe('queued');
  return id;
}

type Script = (message: DeliveryMessage, index: number) => SendOutcome | Promise<SendOutcome>;

function deliveryDeps(
  script?: Script,
  settings: Partial<DeliverySettings> = {},
): DeliveryDeps & {
  provider: ReturnType<typeof createMemoryProvider>;
  enqueued: Array<{ job: CampaignDeliveryJob; startAfter?: Date }>;
} {
  const enqueued: Array<{ job: CampaignDeliveryJob; startAfter?: Date }> = [];
  const provider = createMemoryProvider(
    script ?? ((m, i) => ({ ok: true, messageId: `msg-${i}-${m.to}` })),
  );
  return {
    db: ctx.database.db,
    provider,
    renderer: ctx.app.renderer,
    limiter: { take: async () => {} },
    appOrigin: ORIGIN,
    unsubscribeSecret: ctx.app.config.UNSUBSCRIBE_SECRET,
    settings: { concurrency: 1, ...settings },
    domainPolicy: 'require',
    secretBox: testSecretBox,
    enqueue: async (job, startAfter) => {
      enqueued.push({ job, startAfter });
    },
    enqueued,
  };
}

const job = (t: Tenant, campaignId: string, outages?: number): CampaignDeliveryJob => ({
  organisationId: t.orgId,
  campaignId,
  ...(outages !== undefined ? { outages } : {}),
});

async function recipients(campaignId: string) {
  const rows = await ctx.owner.query<{
    email: string | null;
    status: string;
    failure: string | null;
    attempts: number;
    provider_message_id: string | null;
    next_attempt_at: Date | null;
  }>(
    `select c.email, r.status, r.failure, r.attempts, r.provider_message_id, r.next_attempt_at
     from campaign_recipients r left join contacts c on c.id = r.contact_id
     where r.campaign_id = $1 order by c.email nulls last`,
    [campaignId],
  );
  return rows.rows;
}

/** Extra subscribed contacts, written directly for speed. */
async function bulk(t: Tenant, audienceId: string, n: number, prefix = 'bulk') {
  await ctx.owner.query(
    `with c as (
       insert into contacts (organisation_id, email, first_name)
       select $1, $3 || g || '@example.com', 'Bulk' from generate_series(1, $4::int) g
       returning id
     )
     insert into audience_memberships (organisation_id, audience_id, contact_id, status, source, subscribed_at)
     select $1, $2, id, 'subscribed', 'import', now() from c`,
    [t.orgId, audienceId, prefix, n],
  );
}

const tokenFrom = (m: DeliveryMessage) =>
  /\/api\/unsubscribe\/([A-Za-z0-9_-]+)>$/.exec(m.headers['List-Unsubscribe']!)![1]!;

describe('delivering a campaign', () => {
  it('sends to every recipient, personalised, with one-click unsubscribe, then completes', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await queued(t, s, 2);
    const deps = deliveryDeps();

    const outcome = await handleCampaignDelivery(deps, job(t, id));
    expect(outcome).toMatchObject({ status: 'completed', sent: 2 });
    const sent = deps.provider.sent;
    expect(sent.map((m) => m.to).sort()).toEqual(['ann@example.org', 'eve@example.net']);
    const ann = sent.find((m) => m.to === 'ann@example.org')!;
    expect(ann.subject).toBe('Hello ann');
    expect(ann.from).toEqual({ name: 'Alice Org', address: 'news@alice.example' });
    expect(ann.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    const token = tokenFrom(ann);
    expect(verifyUnsubscribeToken(ctx.app.config.UNSUBSCRIBE_SECRET, token)).toEqual({
      organisationId: t.orgId,
      campaignId: id,
      contactId: s.ann,
    });
    // The footer link in both parts leads to the confirmation page.
    expect(ann.html).toContain(`${ORIGIN}/unsubscribe/${token}`);
    expect(ann.text).toContain(`${ORIGIN}/unsubscribe/${token}`);
    expect(ann.html).not.toMatch(/\{\{/);

    const d = await detail(t, id);
    expect(d.status).toBe('completed');
    expect(d.completedAt).not.toBeNull();
    expect(d.delivery).toMatchObject({ total: 2, sent: 2, pending: 0, failed: 0, skipped: 0 });
    expect((await recipients(id)).every((r) => r.status === 'sent' && r.provider_message_id)).toBe(
      true,
    );
    const contents = await ctx.owner.query(
      `select 1 from campaign_contents where campaign_id = $1`,
      [id],
    );
    expect(contents.rowCount).toBe(0);
    const audit = await ctx.owner.query<{ action: string }>(
      `select action from audit_logs where target_id = $1::text order by id`,
      [id],
    );
    expect(audit.rows.map((r) => r.action)).toEqual(
      expect.arrayContaining(['campaign.queued', 'campaign.sending', 'campaign.completed']),
    );
    // Done: another run does nothing.
    expect(await handleCampaignDelivery(deps, job(t, id))).toMatchObject({ status: 'skipped' });
    expect(deps.provider.attempts).toHaveLength(2);
  });

  it('checks consent again when each recipient’s turn comes', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const sub = [{ audienceId: s.newsletter, status: 'subscribed' }];
    const fay = await contact(t, 'fay@example.org', sub);
    const gus = await contact(t, 'gus@example.org', sub);
    await contact(t, 'hal@example.org', sub);
    const id = await queued(t, s, 5);

    // Between queueing and sending: ann unsubscribes, eve bounces, fay's
    // address is on the suppression list, gus is deleted.
    await ctx.owner.query(
      `update audience_memberships set status = 'unsubscribed' where contact_id = $1`,
      [s.ann],
    );
    await ctx.owner.query(`update contacts set email_status = 'bounced' where id = $1`, [s.eve]);
    await ctx.owner.query(
      `insert into suppressed_addresses (organisation_id, email_hash, reason) values ($1, $2, 'unsubscribed')`,
      [t.orgId, emailHash('fay@example.org')],
    );
    expect(fay).toBeTruthy();
    expect((await t.api('DELETE', `/api/contacts/${gus}`)).statusCode).toBe(204);

    const deps = deliveryDeps();
    expect(await handleCampaignDelivery(deps, job(t, id))).toMatchObject({
      status: 'completed',
      sent: 1,
      skipped: 4,
    });
    expect(deps.provider.attempts.map((m) => m.to)).toEqual(['hal@example.org']);
    const rows = await recipients(id);
    expect(rows.map((r) => [r.email, r.status, r.failure])).toEqual([
      ['ann@example.org', 'skipped', 'unsubscribed'],
      ['eve@example.net', 'skipped', 'not_active'],
      ['fay@example.org', 'skipped', 'suppressed'],
      ['hal@example.org', 'sent', null],
      [null, 'skipped', 'contact_deleted'],
    ]);
    expect(rows.every((r) => r.attempts <= 1)).toBe(true);
  });

  it('retries temporary errors, then gives up; refused messages fail', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await queued(t, s, 2);
    const deps = deliveryDeps((m, i) =>
      m.to === 'ann@example.org'
        ? { ok: false, kind: 'temporary', code: 'smtp_451' }
        : i < 100
          ? { ok: false, kind: 'refused', code: 'smtp_550' }
          : { ok: true, messageId: 'never' },
    );
    const first = await handleCampaignDelivery(deps, job(t, id));
    expect(first).toMatchObject({ status: 'continuing' });
    let rows = await recipients(id);
    expect(rows.map((r) => [r.email, r.status, r.failure, r.attempts])).toEqual([
      ['ann@example.org', 'pending', null, 1],
      ['eve@example.net', 'failed', 'refused_by_provider', 1],
    ]);
    // It waits for the retry time (5 minutes first) rather than spinning.
    const retryAt = rows[0]!.next_attempt_at!.getTime();
    expect(retryAt).toBeGreaterThan(Date.now() + 290_000);
    expect(deps.enqueued.at(-1)?.startAfter?.getTime()).toBe(retryAt);

    for (const expected of [2, 3, 4]) {
      await ctx.owner.query(
        `update campaign_recipients set next_attempt_at = now() - interval '1 second' where campaign_id = $1 and status = 'pending'`,
        [id],
      );
      await handleCampaignDelivery(deps, job(t, id));
      rows = await recipients(id);
      expect(rows[0]!.attempts).toBe(expected);
    }
    expect(rows[0]).toMatchObject({ status: 'failed', failure: 'gave_up', attempts: 4 });
    expect((await detail(t, id)).status).toBe('completed');
    expect(deps.provider.attempts.filter((m) => m.to === 'ann@example.org')).toHaveLength(4);
  });

  it('backs off during an outage without using attempts, then pauses with the reason', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    await bulk(t, s.newsletter, 6);
    const id = await queued(t, s, 8);
    const deps = deliveryDeps(() => ({ ok: false, kind: 'temporary', code: 'smtp_econnection' }));

    const outcome = await handleCampaignDelivery(deps, job(t, id));
    expect(outcome).toMatchObject({ status: 'continuing', waitSeconds: 60 });
    // Five failures in a row and nothing accepted: the rest of the batch is not tried.
    expect(deps.provider.attempts).toHaveLength(5);
    expect(deps.enqueued.at(-1)?.job.outages).toBe(1);
    const rows = await recipients(id);
    expect(rows.every((r) => r.status === 'pending' && r.attempts === 0)).toBe(true);

    const last = await handleCampaignDelivery(deps, job(t, id, 6));
    expect(last).toMatchObject({ status: 'paused' });
    const d = await detail(t, id);
    expect(d.status).toBe('paused');
    expect(d.delivery?.pauseReason).toMatch(/not accepted any messages/);
    expect((await recipients(id)).every((r) => r.status === 'pending' && r.attempts === 0)).toBe(
      true,
    );
  });

  it('pauses on a systemic refusal, puts the recipient back, and resumes', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await queued(t, s, 2);
    const broken = deliveryDeps(() => ({ ok: false, kind: 'systemic', code: 'smtp_eauth' }));
    expect(await handleCampaignDelivery(broken, job(t, id))).toMatchObject({ status: 'paused' });
    expect(broken.provider.attempts).toHaveLength(1);
    let d = await detail(t, id);
    expect(d.status).toBe('paused');
    expect(d.delivery?.pauseReason).toContain('smtp_eauth');
    expect((await recipients(id)).map((r) => [r.status, r.attempts])).toEqual([
      ['pending', 0],
      ['pending', 0],
    ]);

    // Resuming queues a delivery job in the same transaction.
    expect((await t.api('POST', `/api/campaigns/${id}/resume`)).statusCode).toBe(204);
    d = await detail(t, id);
    expect(d.status).toBe('sending');
    expect(d.delivery?.pauseReason).toBeNull();
    const queuedJobs = await ctx.owner.query(
      `select 1 from pgboss.job where name = $1 and singleton_key = $2 and state = 'created'`,
      [QUEUES.campaignDelivery.name, id],
    );
    expect(queuedJobs.rowCount).toBe(1);
    const fixed = deliveryDeps();
    expect(await handleCampaignDelivery(fixed, job(t, id))).toMatchObject({
      status: 'completed',
      sent: 2,
    });
  });

  it('pauses when the provider refuses every message, instead of failing everyone', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    await bulk(t, s.newsletter, 10);
    const id = await queued(t, s, 12);
    const deps = deliveryDeps(() => ({ ok: false, kind: 'refused', code: 'ses_MessageRejected' }));
    expect(await handleCampaignDelivery(deps, job(t, id))).toMatchObject({ status: 'paused' });
    const d = await detail(t, id);
    expect(d.delivery?.pauseReason).toContain('ses_MessageRejected');
    expect((await recipients(id)).every((r) => r.status === 'pending' && r.attempts === 0)).toBe(
      true,
    );
  });

  it('works in time slices, stops when paused or cancelled, and never sends twice', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    await bulk(t, s.newsletter, 3);
    const id = await queued(t, s, 5);

    // A tiny slice: one batch of one, then it hands over to the next job.
    const deps = deliveryDeps(undefined, { batchSize: 1, sliceMs: 1 });
    expect(await handleCampaignDelivery(deps, job(t, id))).toMatchObject({
      status: 'continuing',
      sent: 1,
    });
    expect(deps.enqueued.at(-1)).toMatchObject({ job: job(t, id, 0), startAfter: undefined });

    // Paused: the next run sends nothing.
    expect((await t.api('POST', `/api/campaigns/${id}/pause`)).statusCode).toBe(204);
    expect(await handleCampaignDelivery(deps, job(t, id))).toMatchObject({ status: 'skipped' });
    expect(deps.provider.attempts).toHaveLength(1);
    expect((await t.api('POST', `/api/campaigns/${id}/pause`)).statusCode).toBe(409);
    expect((await t.api('POST', `/api/campaigns/${id}/resume`)).statusCode).toBe(204);

    // A run that died mid-send left a recipient claimed: it is never retried.
    await ctx.owner.query(
      `update campaign_recipients set status = 'sending', claimed_at = now() - interval '30 minutes'
       where id = (select id from campaign_recipients where campaign_id = $1 and status = 'pending' order by id limit 1)`,
      [id],
    );
    expect(await handleCampaignDelivery(deps, job(t, id))).toMatchObject({ sent: 1 });
    const rows = await recipients(id);
    expect(rows.filter((r) => r.failure === 'unknown_outcome')).toHaveLength(1);
    const sentTo = deps.provider.attempts.map((m) => m.to);
    expect(new Set(sentTo).size).toBe(sentTo.length);

    // Cancelled part-way: the rest are never sent; it can be archived, not deleted.
    expect((await t.api('POST', `/api/campaigns/${id}/cancel`)).statusCode).toBe(204);
    expect(await handleCampaignDelivery(deps, job(t, id))).toMatchObject({ status: 'skipped' });
    expect(deps.provider.attempts).toHaveLength(2);
    const del = await t.api('DELETE', `/api/campaigns/${id}`);
    expect(del.statusCode).toBe(409);
    expect(del.json().error.message).toMatch(/Archive it instead/);
    expect((await t.api('POST', `/api/campaigns/${id}/archive`)).statusCode).toBe(204);
    const d = await detail(t, id);
    expect(d.delivery).toMatchObject({ total: 5, sent: 2, failed: 1, pending: 2 });
  });

  it('fails the campaign if its email cannot be rendered', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await queued(t, s, 2);
    const { RenderPoolError } = await import('@mailora/email');
    const deps = {
      ...deliveryDeps(),
      renderer: {
        render: async () => {
          throw new RenderPoolError('RENDER_FAILED', 'broken');
        },
      },
    };
    expect(await handleCampaignDelivery(deps, job(t, id))).toMatchObject({ status: 'failed' });
    const d = await detail(t, id);
    expect(d.status).toBe('failed');
    expect(d.failureReason).toMatch(/could not be prepared/);
    expect(deps.provider.attempts).toHaveLength(0);
    // Nobody received it, so it can still be deleted.
    expect((await t.api('DELETE', `/api/campaigns/${id}`)).statusCode).toBe(204);
  });
});

describe('delivery safeguards (slice 13 review)', () => {
  const pendingUntouched = (rows: Awaited<ReturnType<typeof recipients>>) =>
    rows.filter((r) => r.status === 'pending' && r.attempts === 0).length;

  it('records each send at once, so an immediate bounce event finds it', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await queued(t, s, 2);
    let storedBeforeSecondSend: string | null = null;
    const deps = deliveryDeps(async (_m, i) => {
      if (i === 1) {
        const r = await ctx.owner.query<{ provider_message_id: string }>(
          `select provider_message_id from campaign_recipients
           where campaign_id = $1 and status = 'sent'`,
          [id],
        );
        storedBeforeSecondSend = r.rows[0]?.provider_message_id ?? null;
      }
      return { ok: true, messageId: `<id-${i}@relay.example>` };
    });
    await handleCampaignDelivery(deps, job(t, id));
    // Stored without the angle brackets, as events quote it.
    expect(storedBeforeSecondSend).toBe('id-0@relay.example');
  });

  it('checks consent and the campaign’s status again just before every message', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    await bulk(t, s.newsletter, 3);
    const id = await queued(t, s, 5);
    // Everyone else unsubscribes while the first message goes (all five are
    // already claimed in one batch).
    const deps = deliveryDeps(async (m) => {
      await ctx.owner.query(
        `update audience_memberships set status = 'unsubscribed'
         where audience_id = $1 and contact_id <> (select id from contacts where email = $2)`,
        [s.newsletter, m.to],
      );
      return { ok: true, messageId: 'only-one' };
    });
    expect(await handleCampaignDelivery(deps, job(t, id))).toMatchObject({ status: 'completed' });
    expect(deps.provider.attempts).toHaveLength(1);
    const rows = await recipients(id);
    expect(rows.filter((r) => r.failure === 'unsubscribed')).toHaveLength(4);
  });

  it('stops part-way through a batch when paused, putting the rest back', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    await bulk(t, s.newsletter, 3);
    const id = await queued(t, s, 5);
    const deps = deliveryDeps(async (_m, i) => {
      if (i === 1) {
        expect((await t.api('POST', `/api/campaigns/${id}/pause`)).statusCode).toBe(204);
      }
      return { ok: true, messageId: `m-${i}` };
    });
    expect(await handleCampaignDelivery(deps, job(t, id))).toMatchObject({ status: 'skipped' });
    expect(deps.provider.attempts).toHaveLength(2);
    const rows = await recipients(id);
    expect(rows.filter((r) => r.status === 'sent')).toHaveLength(2);
    expect(pendingUntouched(rows)).toBe(3);
  });

  it('slows down when the provider throttles, without counting it against anyone', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    await bulk(t, s.newsletter, 3);
    const id = await queued(t, s, 5);
    const deps = deliveryDeps((_m, i) =>
      i === 2
        ? { ok: false, kind: 'throttled', code: 'ses_ThrottlingException' }
        : { ok: true, messageId: `m-${i}` },
    );
    expect(await handleCampaignDelivery(deps, job(t, id))).toMatchObject({
      status: 'continuing',
      throttled: true,
      waitSeconds: 30,
      sent: 2,
    });
    let rows = await recipients(id);
    expect(rows.filter((r) => r.status === 'sent')).toHaveLength(2);
    expect(pendingUntouched(rows)).toBe(3);
    expect(deps.enqueued.at(-1)?.startAfter?.getTime()).toBeGreaterThan(Date.now() + 25_000);

    // Throttled with nothing accepted for long enough: paused, nobody failed.
    const stuck = deliveryDeps(() => ({ ok: false, kind: 'throttled', code: 'smtp_421' }));
    expect(await handleCampaignDelivery(stuck, job(t, id, 6))).toMatchObject({ status: 'paused' });
    expect((await detail(t, id)).delivery?.pauseReason).toMatch(/slow down/);
    rows = await recipients(id);
    expect(pendingUntouched(rows)).toBe(3);
  });

  it('never retries a message whose outcome is unknown', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await queued(t, s, 2);
    const deps = deliveryDeps((m) =>
      m.to === 'ann@example.org'
        ? { ok: false, kind: 'unknown', code: 'smtp_etimedout' }
        : { ok: true, messageId: 'eve' },
    );
    expect(await handleCampaignDelivery(deps, job(t, id))).toMatchObject({ status: 'completed' });
    expect((await recipients(id)).map((r) => [r.email, r.status, r.failure])).toEqual([
      ['ann@example.org', 'failed', 'unknown_outcome'],
      ['eve@example.net', 'sent', null],
    ]);
    expect(deps.provider.attempts).toHaveLength(2);
  });

  it('puts back everyone not yet tried when the worker shuts down', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    await bulk(t, s.newsletter, 3);
    const id = await queued(t, s, 5);
    const stopping = new AbortController();
    const deps = {
      ...deliveryDeps((_m, i) => {
        if (i === 1) stopping.abort();
        return { ok: true, messageId: `m-${i}` };
      }),
      signal: stopping.signal,
    };
    expect(await handleCampaignDelivery(deps, job(t, id))).toMatchObject({
      status: 'continuing',
      sent: 2,
    });
    const rows = await recipients(id);
    expect(rows.filter((r) => r.status === 'sent')).toHaveLength(2);
    expect(pendingUntouched(rows)).toBe(3);
    expect(rows.some((r) => r.status === 'sending')).toBe(false);
    // The next worker carries on.
    expect(deps.enqueued.at(-1)?.startAfter).toBeUndefined();
  });

  it('applies the refusal and outage rules to small batches too', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    await bulk(t, s.newsletter, 1);
    // Three refused out of three: the sender, not the recipients.
    const refusedAll = await queued(t, s, 3);
    const refusing = deliveryDeps(() => ({ ok: false, kind: 'refused', code: 'smtp_550' }));
    expect(await handleCampaignDelivery(refusing, job(t, refusedAll))).toMatchObject({
      status: 'paused',
    });
    expect(pendingUntouched(await recipients(refusedAll))).toBe(3);

    // Two temporary failures out of two, nothing accepted: an outage, not two
    // used attempts.
    await ctx.owner.query(
      `update audience_memberships set status = 'unsubscribed'
       where contact_id = (select id from contacts where email = 'bulk1@example.com')`,
    );
    const tail = await queued(t, s, 2);
    const down = deliveryDeps(() => ({ ok: false, kind: 'temporary', code: 'smtp_edns' }));
    expect(await handleCampaignDelivery(down, job(t, tail))).toMatchObject({
      status: 'continuing',
      waitSeconds: 60,
    });
    expect(pendingUntouched(await recipients(tail))).toBe(2);
  });

  it('brings a backed-off job forward on resume, and the sweep leaves live jobs alone', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await queued(t, s, 2);
    // Its job is waiting out a back-off.
    await ctx.owner.query(
      `update pgboss.job set start_after = now() + interval '10 minutes',
         data = data || '{"outages": 3}'::jsonb
       where name = $1 and singleton_key = $2`,
      [QUEUES.campaignDelivery.name, id],
    );
    expect(await campaignsWithDeliveryJob(ctx.database.db, [id])).toEqual(new Set([id]));
    expect((await t.api('POST', `/api/campaigns/${id}/pause`)).statusCode).toBe(204);
    expect((await t.api('POST', `/api/campaigns/${id}/resume`)).statusCode).toBe(204);
    const jobs = await ctx.owner.query<{ due: boolean; data: CampaignDeliveryJob }>(
      `select start_after <= now() as due, data from pgboss.job
       where name = $1 and singleton_key = $2 and state = 'created'`,
      [QUEUES.campaignDelivery.name, id],
    );
    expect(jobs.rows).toHaveLength(1);
    expect(jobs.rows[0]).toMatchObject({ due: true, data: { campaignId: id } });
    expect(jobs.rows[0]!.data.outages).toBeUndefined();

    // A campaign whose job was lost is the only one the sweep restores.
    await ctx.owner.query(`delete from pgboss.job where name = $1 and singleton_key = $2`, [
      QUEUES.campaignDelivery.name,
      id,
    ]);
    expect(await campaignsWithDeliveryJob(ctx.database.db, [id])).toEqual(new Set());
  });

  it('drops the rendered copy when a campaign is cancelled', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    await bulk(t, s.newsletter, 1);
    const id = await queued(t, s, 3);
    await handleCampaignDelivery(deliveryDeps(undefined, { batchSize: 1, sliceMs: 1 }), job(t, id));
    const contents = async () =>
      (await ctx.owner.query(`select 1 from campaign_contents where campaign_id = $1`, [id]))
        .rowCount;
    expect(await contents()).toBe(1);
    expect((await t.api('POST', `/api/campaigns/${id}/cancel`)).statusCode).toBe(204);
    expect(await contents()).toBe(0);
  });
});

describe('unsubscribe links', () => {
  async function delivered() {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await queued(t, s, 2);
    const deps = deliveryDeps();
    await handleCampaignDelivery(deps, job(t, id));
    const ann = deps.provider.sent.find((m) => m.to === 'ann@example.org')!;
    return { t, s, id, token: tokenFrom(ann) };
  }
  const get = (token: string) =>
    ctx.app.inject({ method: 'GET', url: `/api/unsubscribe/${token}` });

  it('shows what it does, unsubscribes once by one-click or the page, and is counted', async () => {
    const { t, s, id, token } = await delivered();
    const info = await get(token);
    expect(info.statusCode, info.body).toBe(200);
    expect(info.json<UnsubscribeInfo>()).toEqual({
      organisationName: 'Alice Org',
      audienceName: 'Newsletter',
      unsubscribed: false,
    });
    // Opening the link (or a scanner fetching it) changes nothing.
    const membership = () =>
      ctx.owner.query<{ status: string; source: string }>(
        `select status, source from audience_memberships where contact_id = $1 and audience_id = $2`,
        [s.ann, s.newsletter],
      );
    expect((await membership()).rows[0]?.status).toBe('subscribed');

    await ctx.owner.query(`delete from analytics_dirty`);
    // RFC 8058 one-click: a form POST from the mail provider, no cookie, no Origin.
    const oneClick = await ctx.app.inject({
      method: 'POST',
      url: `/api/unsubscribe/${token}`,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'List-Unsubscribe=One-Click',
    });
    expect(oneClick.statusCode, oneClick.body).toBe(200);
    expect((await membership()).rows[0]).toEqual({
      status: 'unsubscribed',
      source: 'unsubscribe_link',
    });
    // The campaign's report picks the unsubscribe up at the next rollup.
    expect((await ctx.owner.query(`select 1 from analytics_dirty`)).rowCount).toBe(1);
    // The page's button, later: still fine, still one history entry.
    const again = await ctx.app.inject({
      method: 'POST',
      url: `/api/unsubscribe/${token}`,
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      payload: {},
    });
    expect(again.statusCode).toBe(200);
    const multipart = await ctx.app.inject({
      method: 'POST',
      url: `/api/unsubscribe/${token}`,
      headers: { 'content-type': 'multipart/form-data; boundary=x' },
      payload:
        '--x\r\nContent-Disposition: form-data; name="List-Unsubscribe"\r\n\r\nOne-Click\r\n--x--\r\n',
    });
    expect(multipart.statusCode).toBe(200);
    const events = await ctx.owner.query<{ kind: string; source: string; metadata: unknown }>(
      `select kind, source, metadata from contact_events where contact_id = $1 and kind = 'unsubscribed'`,
      [s.ann],
    );
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0]).toMatchObject({
      source: 'unsubscribe_link',
      metadata: { campaignId: id, audienceName: 'Newsletter' },
    });
    expect((await get(token)).json<UnsubscribeInfo>().unsubscribed).toBe(true);
    expect((await detail(t, id)).delivery?.unsubscribed).toBe(1);
    // Eve is untouched, and the next campaign leaves Ann out.
    const next = await readyCampaign(t, s);
    const check = await t.api('GET', `/api/campaigns/${next}/check`);
    expect(check.json().recipients).toBe(1);
  });

  it('limits requests per link, not per address, so mail providers are not refused', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await queued(t, s, 2);
    const deps = deliveryDeps();
    await handleCampaignDelivery(deps, job(t, id));
    const [annToken, eveToken] = ['ann@example.org', 'eve@example.net'].map((to) =>
      tokenFrom(deps.provider.sent.find((m) => m.to === to)!),
    );
    const oneClick = (token: string) =>
      ctx.app.inject({
        method: 'POST',
        url: `/api/unsubscribe/${token}`,
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: 'List-Unsubscribe=One-Click',
      });
    for (let i = 0; i < 10; i += 1) expect((await oneClick(annToken!)).statusCode).toBe(200);
    expect((await oneClick(annToken!)).statusCode).toBe(429);
    // Another person's link from the same address still works.
    expect((await oneClick(eveToken!)).statusCode).toBe(200);
  });

  it('refuses forged and altered links, and copes with a deleted contact', async () => {
    const { t, s, token } = await delivered();
    for (const bad of ['not-a-token', `${token.slice(0, -2)}AA`, 'x'.repeat(87)]) {
      const res = await ctx.app.inject({ method: 'POST', url: `/api/unsubscribe/${bad}` });
      expect(res.statusCode, bad).toBe(400);
      expect(res.json().error.code).toBe('INVALID_LINK');
      expect((await get(bad)).statusCode).toBe(400);
    }
    expect((await t.api('DELETE', `/api/contacts/${s.ann}`)).statusCode).toBe(204);
    const res = await ctx.app.inject({ method: 'POST', url: `/api/unsubscribe/${token}` });
    expect(res.statusCode).toBe(200);
    expect((await get(token)).json<UnsubscribeInfo>().unsubscribed).toBe(true);
  });
});

describe('bounce mailbox (ADR-0031)', () => {
  const BOUNCE = 'bounces@bounce.example.com';
  const secret = () => ctx.app.config.UNSUBSCRIBE_SECRET;

  /** Delivers to Ann and Eve through the SMTP path, with signed bounce addresses. */
  async function sent() {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await queued(t, s, 2);
    const deps = { ...deliveryDeps(), bounceAddress: BOUNCE };
    await handleCampaignDelivery(deps, job(t, id));
    const returnPath = (to: string) => deps.provider.sent.find((m) => m.to === to)!.returnPath!;
    return { t, s, id, returnPath };
  }

  interface FakeMessage {
    size?: number;
    addresses: string[];
    structure?: MimeNode;
    status?: string;
    retried?: boolean;
  }
  function fakeMailbox(messages: FakeMessage[]) {
    const skipped = new Set<number>();
    const retry = new Set<number>();
    const removed = new Set<number>();
    let closed = false;
    const at = (uid: number) => messages[uid - 1]!;
    const mailbox: BounceMailbox = {
      pending: async () =>
        messages.map((_, i) => i + 1).filter((uid) => !skipped.has(uid) && !removed.has(uid)),
      message: async (uid) => ({
        size: at(uid).size ?? 2000,
        addresses: at(uid).addresses,
        structure: at(uid).structure ?? {
          type: 'multipart/report',
          childNodes: [
            { part: '1', type: 'text/plain' },
            { part: '2', type: 'message/delivery-status' },
          ],
        },
        retried: Boolean(at(uid).retried) || retry.has(uid),
      }),
      part: async (uid, part) => {
        if (part !== '2') return null;
        const status = at(uid).status;
        if (status === 'throw') throw new Error('connection lost');
        return status ?? null;
      },
      skip: async (uid) => {
        skipped.add(uid);
      },
      markRetry: async (uid) => {
        retry.add(uid);
      },
      remove: async (uid) => {
        removed.add(uid);
      },
      close: async () => {
        closed = true;
      },
    };
    return { mailbox, skipped, retry, removed, closed: () => closed };
  }
  const dsn = (recipient: string, status: string, action = 'failed') =>
    `Reporting-MTA: dns; mx.example.net\n\nFinal-Recipient: rfc822; ${recipient}\nAction: ${action}\nStatus: ${status}\n`;
  const poll = (mailbox: BounceMailbox, now?: () => number, signal?: AbortSignal) =>
    handleBounceMailboxPoll({
      db: ctx.database.db,
      open: async () => mailbox,
      address: BOUNCE,
      secret: secret(),
      now,
      signal,
    });
  const contactRow = async (id: string) =>
    (
      await ctx.owner.query<{ email_status: string; soft_bounces: number }>(
        'select email_status, soft_bounces from contacts where id = $1',
        [id],
      )
    ).rows[0]!;
  const sorted = (set: Set<number>) => [...set].sort((a, b) => a - b);

  it('sends with a signed envelope sender per recipient', async () => {
    const { returnPath } = await sent();
    expect(returnPath('ann@example.org')).toMatch(
      /^bounces\+\d+\.[0-9a-f]{20}@bounce\.example\.com$/,
    );
    expect(returnPath('ann@example.org')).not.toBe(returnPath('eve@example.net'));
  });

  it('applies verified reports, deletes them, and keeps everything else', async () => {
    const { s, id, returnPath } = await sent();
    const ann = returnPath('ann@example.org');
    const eve = returnPath('eve@example.net');
    const box = fakeMailbox([
      // 1: a hard bounce for Ann, addressed in Delivered-To.
      { addresses: ['someone@else.example', ann], status: dsn('ann@example.org', '5.1.1') },
      // 2: the same report again: already known.
      { addresses: [ann], status: dsn('ann@example.org', '5.1.1') },
      // 3: a soft bounce for Eve.
      { addresses: [`Bounces <${eve}>`], status: dsn('eve@example.net', '4.2.2') },
      // 4: Ann's token, but a report about someone else: forged or confused.
      { addresses: [ann], status: dsn('bob@example.org', '5.1.1') },
      // 5: an auto-reply to the plain bounce address.
      { addresses: [BOUNCE], structure: { type: 'text/plain' } },
      // 6: a delayed delivery: nothing to apply.
      { addresses: [eve], status: dsn('eve@example.net', '4.4.7', 'delayed') },
      // 7: too large to be a report worth reading.
      { addresses: [eve], size: 5 * 1024 * 1024, status: dsn('eve@example.net', '5.1.1') },
      // 8: a report not understood: kept, not deleted (AUD-533).
      { addresses: [eve], status: 'Final-Recipient: rfc822; eve@example.net\nAction: failed\n' },
      // 9: the status part cannot be read.
      { addresses: [eve] },
    ]);
    const outcome = await poll(box.mailbox);
    expect(outcome).toEqual({
      read: 9,
      applied: 2,
      known: 1,
      nothingToApply: 1,
      notReports: 2,
      unreadable: 2,
      unverified: 1,
      failed: 0,
    });
    expect(sorted(box.removed)).toEqual([1, 2, 3, 6]);
    expect(sorted(box.skipped)).toEqual([4, 5, 7, 8, 9]);
    expect(box.closed()).toBe(true);
    expect(await contactRow(s.ann)).toEqual({ email_status: 'bounced', soft_bounces: 0 });
    expect(await contactRow(s.eve)).toEqual({ email_status: 'active', soft_bounces: 1 });
    const bounced = await ctx.owner.query(
      `select bounce_type from campaign_recipients where campaign_id = $1 and bounced_at is not null order by bounce_type`,
      [id],
    );
    expect(bounced.rows).toEqual([{ bounce_type: 'hard' }, { bounce_type: 'soft' }]);
  });

  it('verifies against the original recipient of forwarded mail (AUD-534)', async () => {
    const { s, returnPath } = await sent();
    const status = `Reporting-MTA: dns; x\n\nOriginal-Recipient: rfc822; ann@example.org\nFinal-Recipient: rfc822; ann@gmail.example\nAction: failed\nStatus: 5.1.1\n`;
    const box = fakeMailbox([{ addresses: [returnPath('ann@example.org')], status }]);
    expect((await poll(box.mailbox)).applied).toBe(1);
    expect((await contactRow(s.ann)).email_status).toBe('bounced');
  });

  it('does not hard-bounce for trouble with the sender or the route (AUD-531)', async () => {
    const { s, returnPath } = await sent();
    const ann = returnPath('ann@example.org');
    const box = fakeMailbox([
      { addresses: [ann], status: dsn('ann@example.org', '5.1.8') },
      { addresses: [returnPath('eve@example.net')], status: dsn('eve@example.net', '5.4.7') },
    ]);
    expect((await poll(box.mailbox)).applied).toBe(2);
    // The sender's trouble does not count; a route down does, as a soft bounce.
    expect(await contactRow(s.ann)).toEqual({ email_status: 'active', soft_bounces: 0 });
    expect(await contactRow(s.eve)).toEqual({ email_status: 'active', soft_bounces: 1 });
  });

  it('tries a failing message once more, then keeps it (AUD-536)', async () => {
    const { returnPath } = await sent();
    const eve = returnPath('eve@example.net');
    const box = fakeMailbox([
      { addresses: [eve], status: 'throw' },
      { addresses: [eve], status: dsn('eve@example.net', '4.2.2') },
    ]);
    // First failure: noted, and the poll stops.
    expect(await poll(box.mailbox)).toMatchObject({ read: 1, failed: 1 });
    expect(sorted(box.retry)).toEqual([1]);
    expect(box.skipped.size).toBe(0);
    // Second: kept for a person, and the rest is read.
    expect(await poll(box.mailbox)).toMatchObject({ read: 2, failed: 1, applied: 1 });
    expect(sorted(box.skipped)).toEqual([1]);
    expect(sorted(box.removed)).toEqual([2]);
  });

  it('keeps a report about a recipient Mailora has not sent to (AUD-541)', async () => {
    const { returnPath } = await sent();
    const token = returnPath('ann@example.org');
    const box = fakeMailbox([
      {
        addresses: [bounceReturnPath(BOUNCE, secret(), 999_999_999, 'ann@example.org')],
        status: dsn('ann@example.org', '5.1.1'),
      },
    ]);
    expect(token).toBeTruthy();
    expect(await poll(box.mailbox)).toMatchObject({ unreadable: 1 });
    expect(sorted(box.skipped)).toEqual([1]);
  });

  it('starts the soft-bounce count again after a message that drew no report (AUD-530)', async () => {
    const { s, id, returnPath } = await sent();
    const eve = returnPath('eve@example.net');
    // Eve's message soft-bounced earlier: one counted.
    await ctx.owner.query(
      `update contacts set soft_bounces = 2, soft_bounce_sent_at = now() - interval '30 days' where id = $1`,
      [s.eve],
    );
    // A message to Eve 10 days ago drew no report: taken as delivered.
    await ctx.owner.query(
      `insert into campaign_recipients (organisation_id, campaign_id, contact_id, status, sent_at, run_id)
       select organisation_id, campaign_id, contact_id, 'sent', now() - interval '10 days', 1
       from campaign_recipients where campaign_id = $1 and contact_id = $2`,
      [id, s.eve],
    );
    const box = fakeMailbox([{ addresses: [eve], status: dsn('eve@example.net', '4.2.2') }]);
    expect((await poll(box.mailbox)).applied).toBe(1);
    expect(await contactRow(s.eve)).toEqual({ email_status: 'active', soft_bounces: 1 });
  });

  it('counts on when no message came between, or one is too recent to judge', async () => {
    const { s, id, returnPath } = await sent();
    await ctx.owner.query(
      `update contacts set soft_bounces = 1, soft_bounce_sent_at = now() - interval '30 days' where id = $1`,
      [s.eve],
    );
    // Sent a day ago: its report may still come.
    await ctx.owner.query(
      `insert into campaign_recipients (organisation_id, campaign_id, contact_id, status, sent_at, run_id)
       select organisation_id, campaign_id, contact_id, 'sent', now() - interval '1 day', 1
       from campaign_recipients where campaign_id = $1 and contact_id = $2`,
      [id, s.eve],
    );
    const box = fakeMailbox([
      { addresses: [returnPath('eve@example.net')], status: dsn('eve@example.net', '4.2.2') },
    ]);
    expect((await poll(box.mailbox)).applied).toBe(1);
    expect(await contactRow(s.eve)).toEqual({ email_status: 'active', soft_bounces: 2 });
  });

  it('does not take a message that bounced itself as delivered', async () => {
    const { s, id, returnPath } = await sent();
    await ctx.owner.query(
      `update contacts set soft_bounces = 1, soft_bounce_sent_at = now() - interval '30 days' where id = $1`,
      [s.eve],
    );
    await ctx.owner.query(
      `insert into campaign_recipients (organisation_id, campaign_id, contact_id, status, sent_at, run_id, bounced_at, bounce_type)
       select organisation_id, campaign_id, contact_id, 'sent', now() - interval '10 days', 1, now() - interval '9 days', 'soft'
       from campaign_recipients where campaign_id = $1 and contact_id = $2`,
      [id, s.eve],
    );
    const box = fakeMailbox([
      { addresses: [returnPath('eve@example.net')], status: dsn('eve@example.net', '4.2.2') },
    ]);
    expect((await poll(box.mailbox)).applied).toBe(1);
    expect(await contactRow(s.eve)).toEqual({ email_status: 'active', soft_bounces: 2 });
  });

  it('suppresses the mailed address when the contact changed its address since', async () => {
    const { t, s, returnPath } = await sent();
    const ann = returnPath('ann@example.org');
    const res = await t.api('PATCH', `/api/contacts/${s.ann}`, { email: 'ann2@example.org' });
    expect(res.statusCode, res.body).toBe(200);
    const box = fakeMailbox([{ addresses: [ann], status: dsn('ann@example.org', '5.1.1') }]);
    expect((await poll(box.mailbox)).applied).toBe(1);
    expect((await contactRow(s.ann)).email_status).toBe('active');
    const listed = await ctx.owner.query(
      `select reason from suppressed_addresses where organisation_id = $1`,
      [t.orgId],
    );
    expect(listed.rows).toEqual([{ reason: 'bounced' }]);
  });

  it('stops taking messages when its time is up or the worker stops', async () => {
    const { returnPath } = await sent();
    const eve = returnPath('eve@example.net');
    const two = () =>
      fakeMailbox([
        { addresses: [eve], status: dsn('eve@example.net', '4.2.2') },
        { addresses: [eve], status: dsn('eve@example.net', '4.2.2') },
      ]);
    let clock = 0;
    const timed = await poll(two().mailbox, () => {
      clock += 3 * 60_000;
      return clock;
    });
    expect(timed.read).toBe(1);
    const stopping = new AbortController();
    stopping.abort();
    expect((await poll(two().mailbox, undefined, stopping.signal)).read).toBe(0);
  });
});

describe('SES events', () => {
  async function delivered() {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await queued(t, s, 2);
    const deps = deliveryDeps((m) => ({
      ok: true,
      messageId: m.to === 'ann@example.org' ? 'ses-ann' : '<eve-1@alice.example>',
    }));
    await handleCampaignDelivery(deps, job(t, id));
    return { t, s, id };
  }
  const post = (body: unknown, contentType = 'text/plain; charset=UTF-8') =>
    ctx.app.inject({
      method: 'POST',
      url: '/api/webhooks/ses',
      headers: { 'content-type': contentType },
      payload: typeof body === 'string' ? body : JSON.stringify(body),
    });
  const notify = (message: string) => post(signer.sign({ Type: 'Notification', Message: message }));
  const contactState = async (id: string) =>
    (
      await ctx.owner.query<{ email_status: string }>(
        `select email_status from contacts where id = $1`,
        [id],
      )
    ).rows[0]?.email_status;

  describe('soft-bounce limit (ADR-0030)', () => {
    const softBounces = async (id: string) =>
      (
        await ctx.owner.query<{ soft_bounces: number }>(
          'select soft_bounces from contacts where id = $1',
          [id],
        )
      ).rows[0]!.soft_bounces;
    const annSoft = () =>
      sesEvent(
        'Bounce',
        'ses-ann',
        { bounce: { bounceType: 'Transient', bounceSubType: 'MailboxFull' } },
        undefined,
        'ann@example.org',
      );

    it('counts soft bounces, and marks the address bounced at the limit', async () => {
      const { s } = await delivered();
      await ctx.owner.query('update contacts set soft_bounces = 2 where id = $1', [s.ann]);
      expect((await notify(annSoft())).statusCode).toBe(200);
      // The same event again counts once.
      expect((await notify(annSoft())).statusCode).toBe(200);
      expect(await softBounces(s.ann)).toBe(3);
      expect(await contactState(s.ann)).toBe('bounced');
      const events = await ctx.owner.query(
        `select metadata from contact_events where contact_id = $1 and kind = 'bounced'`,
        [s.ann],
      );
      expect(events.rows).toEqual([
        { metadata: expect.objectContaining({ softBounces: 3, limit: 3 }) },
      ]);
    });

    it('starts the count again after a delivery to the same address', async () => {
      const { s } = await delivered();
      await ctx.owner.query('update contacts set soft_bounces = 2 where id = $1', [s.ann]);
      const delivery = sesEvent('Delivery', 'ses-ann', {}, undefined, 'ann@example.org');
      expect((await notify(delivery)).statusCode).toBe(200);
      expect(await softBounces(s.ann)).toBe(0);
      expect((await notify(annSoft())).statusCode).toBe(200);
      expect(await softBounces(s.ann)).toBe(1);
      expect(await contactState(s.ann)).toBe('active');
    });

    it('follows the organisation’s setting, or never', async () => {
      const { t, s } = await delivered();
      const set = (softBounceLimit: number | null) =>
        t.api('PATCH', '/api/deliverability/settings', { softBounceLimit });
      expect((await set(1)).statusCode).toBe(400);
      expect((await set(11)).statusCode).toBe(400);
      expect((await set(null)).statusCode).toBe(204);
      expect((await t.api('GET', '/api/deliverability')).json().softBounceLimit).toBeNull();
      await ctx.owner.query('update contacts set soft_bounces = 9 where id = $1', [s.ann]);
      expect((await notify(annSoft())).statusCode).toBe(200);
      expect(await softBounces(s.ann)).toBe(10);
      expect(await contactState(s.ann)).toBe('active');
      expect((await set(5)).statusCode).toBe(204);
      const audit = await ctx.owner.query(
        `select metadata from audit_logs where action = 'deliverability.settings_updated' order by created_at`,
      );
      expect(audit.rows.at(-1)).toEqual({
        metadata: { softBounceLimit: { from: null, to: 5 } },
      });
    });

    const setCount = (id: string, n: number) =>
      ctx.owner.query('update contacts set soft_bounces = $2 where id = $1', [id, n]);
    const annDelivery = (destination: unknown = ['ann@example.org']) =>
      JSON.stringify({ eventType: 'Delivery', mail: { messageId: 'ses-ann', destination } });

    it('starts at 3 for a new organisation', async () => {
      const t = await tenant(ctx);
      expect((await t.api('GET', '/api/deliverability')).json().softBounceLimit).toBe(3);
    });

    it('does not count a refusal of the message itself (AUD-520)', async () => {
      const { s } = await delivered();
      const content = sesEvent(
        'Bounce',
        'ses-ann',
        { bounce: { bounceType: 'Transient', bounceSubType: 'ContentRejected' } },
        undefined,
        'ann@example.org',
      );
      expect((await notify(content)).statusCode).toBe(200);
      expect(await softBounces(s.ann)).toBe(0);
    });

    it('lets a hard bounce after a soft one mark the address bounced', async () => {
      const { s } = await delivered();
      expect((await notify(annSoft())).statusCode).toBe(200);
      const hard = sesEvent(
        'Bounce',
        'ses-ann',
        { bounce: { bounceType: 'Permanent', bounceSubType: 'General' } },
        undefined,
        'ann@example.org',
      );
      expect((await notify(hard)).statusCode).toBe(200);
      expect(await softBounces(s.ann)).toBe(1);
      expect(await contactState(s.ann)).toBe('bounced');
    });

    it('counts for nobody when the address changed or the contact was deleted', async () => {
      const { t, s } = await delivered();
      // Changed behind the API's back, so the count is not reset by the change.
      await ctx.owner.query(`update contacts set email = 'ann9@example.org' where id = $1`, [
        s.ann,
      ]);
      expect((await notify(annSoft())).statusCode).toBe(200);
      expect(await softBounces(s.ann)).toBe(0);
      const eveSoft = sesEvent(
        'Bounce',
        '<eve-1@alice.example>',
        { bounce: { bounceType: 'Transient', bounceSubType: 'General' } },
        undefined,
        'eve@example.net',
      );
      expect((await t.api('DELETE', `/api/contacts/${s.eve}`)).statusCode).toBe(204);
      expect((await notify(eveSoft)).statusCode).toBe(200);
    });

    it('resets nothing for a delivery to an old address, a repeat, or several destinations', async () => {
      const { s } = await delivered();
      // Several destinations: the address mailed is unknown.
      await setCount(s.ann, 2);
      expect((await notify(annDelivery(['ann@example.org', 'bob@example.org']))).statusCode).toBe(
        200,
      );
      expect(await softBounces(s.ann)).toBe(2);
      // A repeat of a delivery already recorded (AUD-523). The first report
      // above recorded it, so this one is late.
      expect((await notify(annDelivery())).statusCode).toBe(200);
      expect(await softBounces(s.ann)).toBe(2);
    });

    it('resets nothing for a delivery to an address the contact no longer holds', async () => {
      const { s } = await delivered();
      await setCount(s.ann, 2);
      await ctx.owner.query(`update contacts set email = 'ann9@example.org' where id = $1`, [
        s.ann,
      ]);
      expect((await notify(annDelivery())).statusCode).toBe(200);
      expect(await softBounces(s.ann)).toBe(2);
    });

    it('stops counting at 100', async () => {
      const { t, s } = await delivered();
      expect(
        (await t.api('PATCH', '/api/deliverability/settings', { softBounceLimit: null }))
          .statusCode,
      ).toBe(204);
      await setCount(s.ann, 100);
      expect((await notify(annSoft())).statusCode).toBe(200);
      expect(await softBounces(s.ann)).toBe(100);
    });

    it('starts the count again when the address is set active again', async () => {
      const { t, s } = await delivered();
      await setCount(s.ann, 2);
      expect((await notify(annSoft())).statusCode).toBe(200);
      expect(await contactState(s.ann)).toBe('bounced');
      const res = await t.api('POST', `/api/contacts/${s.ann}/unsuppress`);
      expect(res.statusCode, res.body).toBe(200);
      expect(await contactState(s.ann)).toBe('active');
      expect(await softBounces(s.ann)).toBe(0);
    });

    it('lets only those who manage deliverability change it', async () => {
      const { api } = await memberWithRole(ctx, 'analyst');
      const res = await api('PATCH', '/api/deliverability/settings', { softBounceLimit: 4 });
      expect(res.statusCode).toBe(403);
    });

    it('starts the count again when the address is changed', async () => {
      const { t, s } = await delivered();
      await ctx.owner.query('update contacts set soft_bounces = 2 where id = $1', [s.ann]);
      const res = await t.api('PATCH', `/api/contacts/${s.ann}`, { email: 'ann2@example.org' });
      expect(res.statusCode, res.body).toBe(200);
      expect(await softBounces(s.ann)).toBe(0);
      const detail = await t.api('GET', `/api/contacts/${s.ann}`);
      expect(detail.json().softBounces).toBe(0);
    });
  });

  it('records deliveries, soft and hard bounces and complaints, once each', async () => {
    const { t, s, id } = await delivered();
    await ctx.owner.query(`delete from analytics_dirty`);
    expect((await notify(sesEvent('Delivery', 'ses-ann'))).statusCode).toBe(200);
    // Reports pick the change up at the next rollup (ADR-0012).
    const dirty = await ctx.owner.query(`select campaign_id from analytics_dirty`);
    expect(dirty.rows).toEqual([{ campaign_id: id }]);

    // Eve was sent through SMTP: matched by the Message-ID header SES quotes.
    const eveBounce = (bounceType: string) =>
      JSON.stringify({
        eventType: 'Bounce',
        mail: { messageId: 'ses-unknown', commonHeaders: { messageId: '<eve-1@alice.example>' } },
        bounce: { bounceType, bounceSubType: 'General' },
      });
    expect((await notify(eveBounce('Transient'))).statusCode).toBe(200);
    expect(await contactState(s.eve)).toBe('active');
    expect((await notify(eveBounce('Permanent'))).statusCode).toBe(200);
    expect((await notify(eveBounce('Permanent'))).statusCode).toBe(200);
    expect(await contactState(s.eve)).toBe('bounced');

    const complaint = sesEvent(
      'Complaint',
      'ses-ann',
      { complaint: { complaintFeedbackType: 'abuse' } },
      undefined,
      'ann@example.org',
    );
    expect((await notify(complaint)).statusCode).toBe(200);
    expect((await notify(complaint)).statusCode).toBe(200);
    expect(await contactState(s.ann)).toBe('suppressed');

    const events = await ctx.owner.query<{ kind: string; source: string; metadata: unknown }>(
      `select kind, source, metadata from contact_events
       where contact_id = any($1) and kind in ('bounced', 'suppressed') order by id`,
      [[s.ann, s.eve]],
    );
    expect(events.rows).toEqual([
      {
        kind: 'bounced',
        source: 'system',
        metadata: { campaignId: id, bounceSubType: 'General' },
      },
      {
        kind: 'suppressed',
        source: 'system',
        metadata: { campaignId: id, reason: 'complaint', feedbackType: 'abuse' },
      },
    ]);
    const d = await detail(t, id);
    expect(d.delivery).toMatchObject({ delivered: 1, bounced: 1, complained: 1 });
    const log = await t.api('GET', `/api/campaigns/${id}/recipients?status=bounced`);
    expect(log.json<CampaignRecipientPage>().recipients).toMatchObject([
      { contact: { email: 'eve@example.net' }, bounceType: 'hard' },
    ]);

    // Mail Mailora did not send (platform email, other systems): accepted, ignored.
    expect((await notify(sesEvent('Bounce', 'not-ours', { bounce: {} }))).statusCode).toBe(200);
    expect((await notify(JSON.stringify({ eventType: 'Open', mail: {} }))).statusCode).toBe(200);
  });

  describe('for a contact deleted since the send (AUD-161)', () => {
    const listed = async (orgId: string) =>
      (
        await ctx.owner.query<{ email_hash: string; reason: string }>(
          `select email_hash, reason::text from suppressed_addresses where organisation_id = $1
           order by reason`,
          [orgId],
        )
      ).rows;
    const hashOf = (email: string) => createHash('sha256').update(email).digest('hex');
    const remove = async (t: Tenant, id: string) =>
      expect((await t.api('DELETE', `/api/contacts/${id}`)).statusCode).toBe(204);
    const eveBounce = (bounceType: string, extra: Record<string, unknown> = {}) =>
      JSON.stringify({
        eventType: 'Bounce',
        mail: {
          messageId: 'ses-unknown',
          destination: ['eve@example.net'],
          commonHeaders: { messageId: '<eve-1@alice.example>' },
        },
        bounce: { bounceType, bounceSubType: 'General', ...extra },
      });

    it('puts a hard-bounced address on the suppression list, so it comes back suppressed', async () => {
      const { t, s } = await delivered();
      await remove(t, s.eve);
      expect(await listed(t.orgId)).toEqual([]);
      // A soft bounce suppresses nothing.
      expect((await notify(eveBounce('Transient'))).statusCode).toBe(200);
      expect(await listed(t.orgId)).toEqual([]);
      const hard = eveBounce('Permanent', {
        bouncedRecipients: [{ emailAddress: 'Eve Example <EVE@example.net>' }],
      });
      expect((await notify(hard)).statusCode).toBe(200);
      expect((await notify(hard)).statusCode).toBe(200);
      expect(await listed(t.orgId)).toEqual([
        { email_hash: hashOf('eve@example.net'), reason: 'bounced' },
      ]);
      // Added again, the address comes back suppressed and is never emailed (AUD-046).
      const again = await t.api('POST', '/api/contacts', { email: 'eve@example.net' });
      expect(again.statusCode, again.body).toBe(201);
      expect(await contactState(again.json<{ id: string }>().id)).toBe('suppressed');
    });

    it('marks a contact added again with the address before the complaint arrived', async () => {
      const { t, s, id } = await delivered();
      await remove(t, s.ann);
      const added = await t.api('POST', '/api/contacts', { email: 'ann@example.org' });
      expect(added.statusCode, added.body).toBe(201);
      const annAgain = added.json<{ id: string }>().id;
      expect(await contactState(annAgain)).toBe('active');

      const complaint = sesEvent(
        'Complaint',
        'ses-ann',
        {
          complaint: {
            complaintFeedbackType: 'abuse',
            complainedRecipients: [{ emailAddress: 'ann@example.org' }],
          },
        },
        undefined,
        'ann@example.org',
      );
      expect((await notify(complaint)).statusCode).toBe(200);
      expect((await notify(complaint)).statusCode).toBe(200);
      expect(await contactState(annAgain)).toBe('suppressed');
      expect(await listed(t.orgId)).toEqual([
        { email_hash: hashOf('ann@example.org'), reason: 'suppressed' },
      ]);
      const events = await ctx.owner.query(
        `select kind, metadata from contact_events where contact_id = $1 and kind = 'suppressed'`,
        [annAgain],
      );
      expect(events.rows).toEqual([
        {
          kind: 'suppressed',
          metadata: {
            campaignId: id,
            reason: 'complaint',
            feedbackType: 'abuse',
            afterSend: 'contact deleted',
          },
        },
      ]);
    });

    it("uses the message's only destination when the event names no recipient", async () => {
      const { t, s } = await delivered();
      await remove(t, s.eve);
      expect((await notify(eveBounce('Permanent'))).statusCode).toBe(200);
      expect(await listed(t.orgId)).toEqual([
        { email_hash: hashOf('eve@example.net'), reason: 'bounced' },
      ]);
    });

    it('suppresses nothing in another organisation', async () => {
      const { t, s } = await delivered();
      const other = await tenant(ctx);
      const theirs = await other.api('POST', '/api/contacts', { email: 'eve@example.net' });
      expect(theirs.statusCode).toBe(201);
      await remove(t, s.eve);
      expect((await notify(eveBounce('Permanent'))).statusCode).toBe(200);
      expect(await listed(t.orgId)).toEqual([
        { email_hash: hashOf('eve@example.net'), reason: 'bounced' },
      ]);
      expect(await listed(other.orgId)).toEqual([]);
      expect(await contactState(theirs.json<{ id: string }>().id)).toBe('active');
    });

    it('acts only on the address that was mailed, not one the bounce report names', async () => {
      const { t, s } = await delivered();
      await remove(t, s.eve);
      const other = await t.api('POST', '/api/contacts', { email: 'fwd@example.com' });
      // Forwarding, or a hostile mail server: the report names someone else.
      const forwarded = eveBounce('Permanent', {
        bouncedRecipients: [{ emailAddress: 'fwd@example.com' }],
      });
      expect((await notify(forwarded)).statusCode).toBe(200);
      expect(await listed(t.orgId)).toEqual([]);
      expect(await contactState(other.json<{ id: string }>().id)).toBe('active');
    });

    it('suppresses the old address when the contact changed address since the send', async () => {
      const { t, s, id } = await delivered();
      const changed = await t.api('PATCH', `/api/contacts/${s.eve}`, {
        email: 'eve.new@example.net',
      });
      expect(changed.statusCode, changed.body).toBe(200);
      expect((await notify(eveBounce('Permanent'))).statusCode).toBe(200);
      // The contact's new address never bounced: it is left alone.
      expect(await contactState(s.eve)).toBe('active');
      expect(await listed(t.orgId)).toEqual([
        { email_hash: hashOf('eve@example.net'), reason: 'bounced' },
      ]);
      const again = await t.api('POST', '/api/contacts', { email: 'eve@example.net' });
      expect(await contactState(again.json<{ id: string }>().id)).toBe('suppressed');
      void id;
    });

    it('does not turn a suppressed re-added contact into a bounced one', async () => {
      const { t, s } = await delivered();
      await remove(t, s.eve);
      const added = await t.api('POST', '/api/contacts', { email: 'eve@example.net' });
      const eveAgain = added.json<{ id: string }>().id;
      await ctx.owner.query(`update contacts set email_status = 'suppressed' where id = $1`, [
        eveAgain,
      ]);
      expect((await notify(eveBounce('Permanent'))).statusCode).toBe(200);
      expect(await contactState(eveAgain)).toBe('suppressed');
      expect(await listed(t.orgId)).toEqual([
        { email_hash: hashOf('eve@example.net'), reason: 'bounced' },
      ]);
    });
  });

  it('refuses anything that is not a verified message from an allowed topic', async () => {
    const good = signer.sign({ Type: 'Notification', Message: sesEvent('Delivery', 'x') });
    expect((await post({ ...good, Message: sesEvent('Delivery', 'y') })).statusCode).toBe(403);
    const otherTopic = signer.sign({
      Type: 'Notification',
      Message: '{}',
      TopicArn: 'arn:aws:sns:eu-west-1:123456789012:someone-else',
    });
    expect((await post(otherTopic)).statusCode).toBe(403);
    const offHost = signer.sign({
      Type: 'Notification',
      Message: '{}',
      SigningCertURL: 'https://attacker.example/cert.pem',
    });
    expect((await post(offHost)).statusCode).toBe(403);
    expect((await post('not json')).statusCode).toBe(400);
    expect((await post({ hello: 'world' })).statusCode).toBe(400);
    // Also accepted as application/json, and without a session or Origin.
    expect((await post(good, 'application/json')).statusCode).toBe(200);
  });

  it('asks SNS to retry an unmatched event for mail sent moments ago', async () => {
    expect((await notify(sesEvent('Bounce', 'not-recorded-yet', {}, 5_000))).statusCode).toBe(503);
    // Older unmatched events (other mail on the same topic) are acknowledged.
    expect((await notify(sesEvent('Bounce', 'not-ours'))).statusCode).toBe(200);
  });

  it('confirms subscriptions only to SNS addresses', async () => {
    const subscribe = 'https://sns.eu-west-1.amazonaws.com/?Action=ConfirmSubscription&Token=abc';
    const res = await post(
      signer.sign({
        Type: 'SubscriptionConfirmation',
        Message: 'You have chosen to subscribe',
        SubscribeURL: subscribe,
        Token: 'abc',
      }),
    );
    expect(res.statusCode).toBe(200);
    expect(confirmed).toContain(subscribe);
    const evil = await post(
      signer.sign({
        Type: 'SubscriptionConfirmation',
        Message: 'x',
        SubscribeURL: 'https://attacker.example/?Action=ConfirmSubscription',
        Token: 'abc',
      }),
    );
    expect(evil.statusCode).toBe(400);
    expect(confirmed).not.toContain('https://attacker.example/?Action=ConfirmSubscription');
  });

  it('is switched off without an allowed topic', async () => {
    const off = await createTestContext({ SES_SNS_TOPIC_ARNS: '' });
    try {
      const res = await off.app.inject({
        method: 'POST',
        url: '/api/webhooks/ses',
        headers: { 'content-type': 'text/plain' },
        payload: JSON.stringify(signer.sign({ Type: 'Notification', Message: '{}' })),
      });
      expect(res.statusCode).toBe(404);
    } finally {
      await off.close();
    }
  });
});

describe('the delivery log, permissions and tenancy', () => {
  it('pages through recipients by status, for members who may see contacts', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    await bulk(t, s.newsletter, 53);
    const id = await queued(t, s, 55);
    await handleCampaignDelivery(deliveryDeps(), job(t, id));

    const first = await t.api('GET', `/api/campaigns/${id}/recipients`);
    expect(first.statusCode, first.body).toBe(200);
    const page = first.json<CampaignRecipientPage>();
    expect(page.recipients).toHaveLength(50);
    expect(page.next).not.toBeNull();
    expect(page.recipients[0]).toMatchObject({ status: 'sent', attempts: 1, failure: null });
    const second = (
      await t.api('GET', `/api/campaigns/${id}/recipients?after=${page.next}`)
    ).json<CampaignRecipientPage>();
    expect(second.recipients).toHaveLength(5);
    expect(second.next).toBeNull();
    const ids = [...page.recipients, ...second.recipients].map((r) => r.id);
    expect(new Set(ids).size).toBe(55);
    const none = await t.api('GET', `/api/campaigns/${id}/recipients?status=failed`);
    expect(none.json<CampaignRecipientPage>().recipients).toEqual([]);
    expect((await t.api('GET', `/api/campaigns/${id}/recipients?status=nope`)).statusCode).toBe(
      400,
    );

    // Another organisation sees nothing.
    const other = await tenant(ctx, 'Mallory');
    expect((await other.api('GET', `/api/campaigns/${id}/recipients`)).statusCode).toBe(404);
    expect((await other.api('POST', `/api/campaigns/${id}/pause`)).statusCode).toBe(404);
  });

  it('lets only senders pause, resume and cancel', async () => {
    const { owner, api } = await memberWithRole(ctx, 'read_only');
    const s = await seeded(owner);
    const id = await queued(owner, s, 2);
    expect((await api('GET', `/api/campaigns/${id}/recipients`)).statusCode).toBe(200);
    for (const action of ['pause', 'resume', 'cancel']) {
      expect((await api('POST', `/api/campaigns/${id}/${action}`)).statusCode, action).toBe(403);
    }
    const d = (await api('GET', `/api/campaigns/${id}`)).json<CampaignDetail>();
    expect(d.delivery).toMatchObject({ total: 2, pending: 2 });
  });

  it('finds campaigns in delivery across organisations for the hourly sweep', async () => {
    const a = await tenant(ctx, 'Alice');
    const b = await tenant(ctx, 'Bob');
    const queuedA = await queued(a, await seeded(a), 2);
    const sb = await seeded(b);
    const sendingB = await queued(b, sb, 2);
    await handleCampaignDelivery(
      deliveryDeps(undefined, { batchSize: 1, sliceMs: 1 }),
      job(b, sendingB),
    );
    const done = await queued(b, sb, 2);
    await handleCampaignDelivery(deliveryDeps(), job(b, done));
    const found = await campaignsInDelivery(ctx.database.db);
    expect(found.map((c) => c.campaignId).sort()).toEqual([queuedA, sendingB].sort());
  });

  it('keeps every organisation-owned table behind forced row-level security', async () => {
    const tables = await ctx.owner.query<{ table: string; rls: boolean; forced: boolean }>(
      `select c.relname as table, c.relrowsecurity as rls, c.relforcerowsecurity as forced
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
       join pg_attribute a on a.attrelid = c.oid and a.attname = 'organisation_id' and not a.attisdropped
       where c.relkind in ('r', 'p')
       order by c.relname`,
    );
    expect(tables.rows.map((r) => r.table)).toEqual(
      expect.arrayContaining(['campaign_contents', 'campaign_recipients']),
    );
    // audit_logs keeps platform events (no organisation) and is append-only by grant.
    // platform_errors (ADR-0017) holds an error code, route and fixed message, no tenant data;
    // the app may only insert, and administrators read it through a function.
    const exempt = new Set(['audit_logs', 'platform_errors']);
    const unprotected = tables.rows.filter((r) => !(r.rls && r.forced) && !exempt.has(r.table));
    expect(unprotected).toEqual([]);
  });
});

describe('sending domains (slice 14)', () => {
  it('signs every message with the sender domain’s DKIM key', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await queued(t, s, 2);
    const deps = deliveryDeps();
    await handleCampaignDelivery(deps, job(t, id));
    const stored = await ctx.owner.query<{ dkim_selector: string }>(
      `select dkim_selector from sending_domains where organisation_id = $1`,
      [t.orgId],
    );
    for (const m of deps.provider.sent) {
      expect(m.dkim).toMatchObject({
        domainName: 'alice.example',
        keySelector: stored.rows[0]!.dkim_selector,
      });
      expect(m.dkim?.privateKey).toContain('BEGIN PRIVATE KEY');
    }
  });

  it('pauses instead of sending when the domain is no longer verified', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await queued(t, s, 2);
    await ctx.owner.query(
      `update sending_domains set dkim_status = 'not_found' where organisation_id = $1`,
      [t.orgId],
    );
    const deps = deliveryDeps();
    expect(await handleCampaignDelivery(deps, job(t, id))).toMatchObject({ status: 'skipped' });
    expect(deps.provider.attempts).toHaveLength(0);
    const d = await detail(t, id);
    expect(d.status).toBe('paused');
    expect(d.delivery?.pauseReason).toMatch(
      /alice\.example is no longer a verified sending domain/,
    );
    expect((await recipients(id)).every((r) => r.status === 'pending')).toBe(true);
    // The dashboard says why: the domain, not the provider.
    const o = (await t.api('GET', '/api/deliverability')).json<DeliverabilityOverview>();
    expect(o.automaticPauses[0]).toMatchObject({ cause: 'sending_domain', stillPaused: true });
    const codes = o.warnings.map((w) => w.code);
    expect(codes).toContain('DOMAIN_VERIFICATION_LOST');
    expect(codes).not.toContain('PROVIDER_RESTRICTION');

    // Under the development policy it sends, unsigned.
    await t.api('POST', `/api/campaigns/${id}/resume`);
    const warn = { ...deliveryDeps(), domainPolicy: 'warn' as const };
    expect(await handleCampaignDelivery(warn, job(t, id))).toMatchObject({ status: 'completed' });
    expect(warn.provider.sent.every((m) => m.dkim === undefined)).toBe(true);
  });

  it('will not schedule a campaign from an unverified domain; a subdomain of a verified one is fine', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await readyCampaign(t, s);
    await t.api('PATCH', `/api/campaigns/${id}`, { fromEmail: 'news@other.example' });
    const check = await t.api('GET', `/api/campaigns/${id}/check`);
    expect(check.json().issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ severity: 'error', code: 'SENDER_DOMAIN_UNVERIFIED' }),
      ]),
    );
    const refused = await t.api('POST', `/api/campaigns/${id}/schedule`, {
      sendAt: 'now',
      confirmRecipients: 2,
    });
    expect(refused.statusCode).toBe(409);

    await t.api('PATCH', `/api/campaigns/${id}`, { fromEmail: 'news@mail.alice.example' });
    const ok = await t.api('GET', `/api/campaigns/${id}/check`);
    expect(ok.json().ready).toBe(true);
  });

  it('summarises the last 30 days on the deliverability overview', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await queued(t, s, 2);
    await handleCampaignDelivery(deliveryDeps(), job(t, id));
    await ctx.owner.query(
      `update campaign_recipients r set bounced_at = now(), bounce_type = 'hard'
       from contacts c where c.id = r.contact_id and c.email = 'ann@example.org'`,
    );
    await ctx.owner.query(
      `update campaign_recipients r set complained_at = now()
       from contacts c where c.id = r.contact_id and c.email = 'eve@example.net'`,
    );
    // Another organisation's figures stay out.
    const other = await tenant(ctx, 'Bob');

    const res = await t.api('GET', '/api/deliverability');
    expect(res.statusCode).toBe(200);
    const o = res.json<DeliverabilityOverview>();
    expect(o.days).toHaveLength(30);
    expect(o.days.at(-1)).toMatchObject({ sent: 2, hardBounces: 1, complaints: 1 });
    expect(o.totals).toMatchObject({ sent: 2, hardBounces: 1, complaints: 1, failed: 0 });
    // Too few sends for a meaningful rate.
    expect(o.bounceRate).toBeNull();
    expect(o.domains).toEqual([expect.objectContaining({ domain: 'alice.example', ready: true })]);
    expect(o.sending.sentLast24Hours).toBe(2);
    expect(o.warnings.map((w) => w.code)).not.toContain('NO_VERIFIED_DOMAIN');

    const theirs = (await other.api('GET', '/api/deliverability')).json<DeliverabilityOverview>();
    expect(theirs.totals.sent).toBe(0);
    expect(theirs.warnings.map((w) => w.code)).toContain('NO_VERIFIED_DOMAIN');
    expect(theirs.warnings.find((w) => w.code === 'NO_VERIFIED_DOMAIN')).toMatchObject({
      severity: 'error',
      message: expect.stringContaining('can only be sent from a verified domain'),
    });

    // Under the development-only `warn` policy sending still works, so the
    // warning must not claim otherwise.
    const config = ctx.app.config as { SENDING_DOMAIN_POLICY: 'require' | 'warn' };
    const before = config.SENDING_DOMAIN_POLICY;
    config.SENDING_DOMAIN_POLICY = 'warn';
    try {
      const dev = (await other.api('GET', '/api/deliverability')).json<DeliverabilityOverview>();
      const w = dev.warnings.find((x) => x.code === 'NO_VERIFIED_DOMAIN');
      expect(w).toMatchObject({
        severity: 'warning',
        message: expect.stringContaining('unsigned'),
      });
      expect(w?.message).not.toContain('cannot be sent');
    } finally {
      config.SENDING_DOMAIN_POLICY = before;
    }
  });

  it('warns about high bounce rates and automatic pauses', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    await bulk(t, s.newsletter, 120);
    const id = await queued(t, s, 122);
    await handleCampaignDelivery(deliveryDeps(undefined, { batchSize: 200 }), job(t, id));
    await ctx.owner.query(
      `update campaign_recipients set bounced_at = now(), bounce_type = 'hard'
       where id in (select id from campaign_recipients where campaign_id = $1 limit 10)`,
      [id],
    );
    const o = (await t.api('GET', '/api/deliverability')).json<DeliverabilityOverview>();
    expect(o.bounceRate).toBeCloseTo(10 / 122);
    expect(o.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'HIGH_BOUNCE_RATE', severity: 'error' }),
      ]),
    );
  });
});

describe('conditional rows (ADR-0026)', () => {
  it("sends each contact only the rows their fields match, without anyone else's", async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const field = await t.api('POST', '/api/custom-fields', {
      label: 'Plan',
      key: 'plan',
      type: 'text',
    });
    expect(field.statusCode, field.body).toBe(201);
    const fieldId = field.json<{ id: string }>().id;
    const vip = await t.api('POST', '/api/custom-fields', {
      label: 'VIP',
      key: 'vip',
      type: 'boolean',
    });
    const vipId = vip.json<{ id: string }>().id;
    const patched = await t.api('PATCH', `/api/contacts/${s.ann}`, {
      attributes: { [fieldId]: 'Pro', [vipId]: true },
    });
    expect(patched.statusCode, patched.body).toBeLessThan(300);

    // The sendable starter email, plus a row for Pro members and one for everyone else.
    const doc = structuredClone(
      (await t.api('GET', `/api/designs/${s.design}`)).json<{ document: EmailDocument }>().document,
    );
    const row = (id: string, words: string, showIf: EmailDocument['rows'][number]['showIf']) =>
      ({
        ...structuredClone(doc.rows.at(-1)!),
        id,
        showIf,
        columns: [
          {
            id: `${id}c`,
            padding: { top: 0, right: 0, bottom: 0, left: 0 },
            verticalAlign: 'top' as const,
            blocks: [
              {
                id: `${id}t`,
                type: 'text' as const,
                padding: { top: 0, right: 0, bottom: 0, left: 0 },
                content: [{ type: 'paragraph' as const, children: [{ text: words }] }],
              },
            ],
          },
        ],
      }) as unknown as EmailDocument['rows'][number];
    doc.rows.unshift(
      row('pro', 'Your Pro upgrade is live', {
        match: 'all',
        rules: [{ field: 'contact.plan', op: 'is', value: 'pro' }],
      }),
      row('free', 'Upgrade to Pro today', {
        match: 'all',
        rules: [{ field: 'contact.plan', op: 'is_not', value: 'pro' }],
      }),
      // A yes/no field reads Yes or No, as the builder offers it.
      row('vip', 'A VIP gift for you', {
        match: 'all',
        rules: [{ field: 'contact.vip', op: 'is', value: 'Yes' }],
      }),
    );
    const design = await t.api('POST', '/api/designs', { name: 'Plans', document: doc });
    expect(design.statusCode, design.body).toBe(201);
    const id = await queued(t, { ...s, design: design.json<{ id: string }>().id }, 2);
    // While it is being sent, the field its rules read cannot be deleted.
    const refused = await t.api('DELETE', `/api/custom-fields/${fieldId}`);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: { code: 'FIELD_IN_USE' } });
    expect(refused.body).toMatch(/decides who sees a section of the campaign/);
    const deps = deliveryDeps();
    expect(await handleCampaignDelivery(deps, job(t, id))).toMatchObject({ sent: 2 });
    const ann = deps.provider.sent.find((m) => m.to === 'ann@example.org')!;
    const eve = deps.provider.sent.find((m) => m.to === 'eve@example.net')!;
    expect(ann.html).toContain('Your Pro upgrade is live');
    expect(ann.text).toContain('Your Pro upgrade is live');
    expect(ann.html).not.toContain('Upgrade to Pro today');
    expect(ann.text).not.toContain('Upgrade to Pro today');
    expect(eve.html).toContain('Upgrade to Pro today');
    expect(eve.html).not.toContain('Your Pro upgrade is live');
    expect(eve.text).not.toContain('Your Pro upgrade is live');
    expect(ann.html).toContain('A VIP gift for you');
    expect(eve.html).not.toContain('A VIP gift for you');
    for (const m of [ann, eve]) expect(`${m.html}${m.text}`).not.toMatch(/\{\{mlr-/);
    // Once it has been sent the field can go.
    expect((await t.api('DELETE', `/api/custom-fields/${fieldId}`)).statusCode).toBe(204);
  });

  it('refuses to schedule a campaign whose rule uses a field that does not exist', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const doc = (await t.api('GET', `/api/designs/${s.design}`)).json<{ document: EmailDocument }>()
      .document;
    doc.rows[0]!.showIf = {
      match: 'all',
      rules: [{ field: 'contact.tier', op: 'is_set', value: '' }],
    };
    const design = await t.api('POST', '/api/designs', { name: 'Broken', document: doc });
    const id = await readyCampaign(t, { ...s, design: design.json<{ id: string }>().id });
    const res = await t.api('POST', `/api/campaigns/${id}/schedule`, {
      sendAt: 'now',
      confirmRecipients: 2,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json<{ error: { code: string } }>().error.code).toBe('CAMPAIGN_NOT_READY');
    expect(res.body).toContain('field that does not exist: tier');
  });
});
