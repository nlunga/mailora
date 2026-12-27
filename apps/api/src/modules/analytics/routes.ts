/**
 * Analytics and reports (brief §7 and §15, ADR-0012). Everything reads the
 * rollup tables (`org_daily_stats`, `campaign_stats`) or small indexed
 * ranges; nothing recomputes campaigns on a page load except a campaign
 * report opened before its first rollup.
 *
 * Permissions: `analytics:read` for figures; the per-recipient activity
 * export also needs `contacts:export` (it lists addresses) and is audited.
 */
import { Readable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { sql, type SQL } from 'drizzle-orm';
import type { AutomationActivity, AutomationActivityPeriod } from '@mailora/shared';
import { z } from 'zod';
import {
  addDays,
  analyticsRangeSchema,
  campaignCompareSchema,
  csvLine,
  hasPermission,
  previousRange,
  rate,
  type AnalyticsActivity,
  type AnalyticsDay,
  type AnalyticsOverview,
  type AnalyticsPeriod,
  type AudienceReportRow,
  type CampaignPerformanceRow,
  type CampaignReport,
  type CampaignStatus,
  type EngagementRates,
  type EngagementTotals,
  type RevenueSummary,
} from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import { recordAudit } from '../../lib/audit.js';
import { AppError, forbidden, notFound, parseInput } from '../../lib/errors.js';
import { clientMeta, requireAuth, userRateLimitKey } from '../../lib/http.js';
import { inActiveOrganisation } from '../../lib/organisation-scope.js';
import { refreshCampaignStats } from './stats.js';

const idParams = z.object({ id: z.uuid() });
/** A report with new activity is recomputed on view once its figures are this old. */
export const REPORT_REFRESH_AFTER_MS = 15_000;
const reportLimit = {
  config: { rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: userRateLimitKey } },
};
const exportLimit = {
  config: { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: userRateLimitKey } },
};

/** Rates shared by every report. Opens and clicks are of people (estimated). */
export function engagementRates(t: {
  sent: number;
  hardBounces: number;
  softBounces: number;
  complaints: number;
  unsubscribes: number;
  opens: number;
  clicks: number;
}): EngagementRates {
  const accepted = Math.max(0, t.sent - t.hardBounces - t.softBounces);
  return {
    openRate: rate(t.opens, accepted),
    clickRate: rate(t.clicks, accepted),
    clickToOpenRate: rate(t.clicks, t.opens),
    bounceRate: rate(t.hardBounces + t.softBounces, t.sent),
    complaintRate: rate(t.complaints, t.sent),
    unsubscribeRate: rate(t.unsubscribes, t.sent),
  };
}

type StatsRow = {
  campaign_id: string;
  refreshed_at: Date;
  recipients: number;
  sent: number;
  delivered: number;
  failed: number;
  skipped: number;
  hard_bounces: number;
  soft_bounces: number;
  complaints: number;
  unsubscribes: number;
  opens_unique: number;
  opens_human_unique: number;
  opens_total: number;
  clicks_unique: number;
  clicks_human_unique: number;
  clicks_total: number;
  links: CampaignReport['links'];
  devices: Record<string, number>;
  clients: Record<string, number>;
  timeline: CampaignReport['timeline'];
};

function totalsOf(s: StatsRow, providerReportsDelivery: boolean): EngagementTotals {
  return {
    sent: s.sent,
    delivered: providerReportsDelivery ? s.delivered : null,
    hardBounces: s.hard_bounces,
    softBounces: s.soft_bounces,
    complaints: s.complaints,
    unsubscribes: s.unsubscribes,
    opensUnique: s.opens_unique,
    opensHumanUnique: s.opens_human_unique,
    clicksUnique: s.clicks_unique,
    clicksHumanUnique: s.clicks_human_unique,
  };
}

const ratesOf = (s: StatsRow) =>
  engagementRates({
    sent: s.sent,
    hardBounces: s.hard_bounces,
    softBounces: s.soft_bounces,
    complaints: s.complaints,
    unsubscribes: s.unsubscribes,
    opens: s.opens_human_unique,
    clicks: s.clicks_human_unique,
  });

const ACTIVITY: Record<string, string> = {
  'campaign.scheduled': 'Campaign scheduled',
  'campaign.sending': 'Campaign started sending',
  'campaign.completed': 'Campaign finished sending',
  'campaign.paused': 'Campaign paused',
  'campaign.resumed': 'Campaign resumed',
  'campaign.cancelled': 'Campaign cancelled',
  'campaign.failed': 'Campaign not sent',
  'contacts.imported': 'Contacts imported',
  'audience.created': 'Audience created',
  'segment.created': 'Segment created',
  'sending_domain.verified': 'Sending domain verified',
  'sending_domain.verification_lost': 'Sending domain no longer verified',
  'automation.published': 'Automation published',
  'automation.paused': 'Automation paused',
  'automation.resumed': 'Automation resumed',
};

/**
 * Automation runs in a period (slice A): counted through the indexes on
 * (organisation_id, entered_at) and (organisation_id, finished_at, status).
 */
async function automationPeriod(
  tx: Transaction,
  organisationId: string,
  start: SQL,
  end: SQL,
): Promise<AutomationActivityPeriod> {
  const [row] = (
    await tx.execute<{ entered: number; completed: number; exited: number; failed: number }>(sql`
      select
        (select count(*) from automation_runs
          where organisation_id = ${organisationId}
            and entered_at >= ${start} and entered_at < ${end})::int as entered,
        count(*) filter (where status = 'completed')::int as completed,
        count(*) filter (where status = 'exited')::int as exited,
        count(*) filter (where status = 'failed')::int as failed
      from automation_runs
      where organisation_id = ${organisationId} and finished_at is not null
        and finished_at >= ${start} and finished_at < ${end}`)
  ).rows;
  return row!;
}

async function automationActivity(
  tx: Transaction,
  organisationId: string,
  current: { start: SQL; end: SQL },
  previous: { start: SQL; end: SQL },
): Promise<AutomationActivity> {
  const [live] = (
    await tx.execute<{ n: number }>(sql`
      select coalesce(sum(n), 0)::int as n from automation_run_counts
      where organisation_id = ${organisationId} and status in ('active', 'waiting')`)
  ).rows;
  const top = await tx.execute<{
    id: string;
    name: string;
    status: string;
    entered: number;
    completed: number;
    sent: number;
    opens: number;
    clicks: number;
  }>(sql`
    with entered as (
      select automation_id, count(*)::int as entered,
        count(*) filter (where status = 'completed')::int as completed
      from automation_runs
      where organisation_id = ${organisationId}
        and entered_at >= ${current.start} and entered_at < ${current.end}
      group by automation_id
      order by entered desc, automation_id
      limit 5)
    select a.id, a.name, a.status, e.entered, e.completed,
      coalesce(sum(s.sent), 0)::int as sent,
      coalesce(sum(s.opens_human_unique), 0)::int as opens,
      coalesce(sum(s.clicks_human_unique), 0)::int as clicks
    from entered e
    join automations a on a.organisation_id = ${organisationId} and a.id = e.automation_id
    left join campaigns c on c.organisation_id = a.organisation_id and c.automation_id = a.id
      and c.kind = 'automation' and c.automation_retired_at is null
    left join campaign_stats s on s.campaign_id = c.id
    group by a.id, a.name, a.status, e.entered, e.completed
    order by e.entered desc, a.id`);
  return {
    current: await automationPeriod(tx, organisationId, current.start, current.end),
    previous: await automationPeriod(tx, organisationId, previous.start, previous.end),
    inProgress: live?.n ?? 0,
    top: top.rows.map((r) => ({
      id: r.id,
      name: r.name,
      status: r.status,
      entered: r.entered,
      completed: r.completed,
      emailsSent: r.sent,
      humanOpens: r.opens,
      humanClicks: r.clicks,
    })),
  };
}

async function campaignRows(
  tx: Transaction,
  organisationId: string,
  where: ReturnType<typeof sql>,
  limit: number,
  delivered: boolean,
): Promise<CampaignPerformanceRow[]> {
  const rows = await tx.execute<
    StatsRow & {
      id: string;
      name: string;
      status: CampaignStatus;
      started_at: Date | null;
      audience_name: string | null;
    }
  >(sql`
    select c.id, c.name, c.status, c.started_at, a.name as audience_name, s.*
    from campaigns c
    join campaign_stats s on s.campaign_id = c.id
    left join audiences a on a.organisation_id = c.organisation_id and a.id = c.audience_id
    where c.organisation_id = ${organisationId} and c.kind = 'regular' and ${where}
    order by c.started_at desc nulls last, c.id
    limit ${limit}`);
  return rows.rows.map((r) => ({
    id: r.id,
    name: r.name,
    status: r.status,
    startedAt: r.started_at ? new Date(r.started_at).toISOString() : null,
    audienceName: r.audience_name,
    totals: totalsOf(r, delivered),
    rates: ratesOf(r),
  }));
}

/** Orders in a time range (ADR-0015): all, and those attributed to a campaign, per currency. */
async function revenueSummary(
  tx: Transaction,
  organisationId: string,
  start: SQL,
  end: SQL,
): Promise<RevenueSummary> {
  const rows = (
    await tx.execute<{
      currency: string;
      orders: number;
      total: string;
      a_orders: number;
      a_total: string;
    }>(sql`
      select currency, count(*)::int as orders, sum(total_minor)::text as total,
             count(attributed_campaign_id)::int as a_orders,
             coalesce(sum(total_minor) filter (where attributed_campaign_id is not null), 0)::text as a_total
      from commerce_events
      where organisation_id = ${organisationId} and type = 'order_placed'
        and occurred_at >= ${start} and occurred_at < ${end}
      group by currency order by currency`)
  ).rows;
  const out: RevenueSummary = {
    orders: 0,
    revenue: {},
    attributedOrders: 0,
    attributedRevenue: {},
  };
  for (const r of rows) {
    out.orders += r.orders;
    out.attributedOrders += r.a_orders;
    out.revenue[r.currency] = Number(r.total);
    if (Number(r.a_total) > 0) out.attributedRevenue[r.currency] = Number(r.a_total);
  }
  return out;
}

/** Orders attributed to one campaign, per currency (ADR-0015). */
async function campaignRevenue(tx: Transaction, organisationId: string, campaignId: string) {
  const rows = (
    await tx.execute<{ currency: string; orders: number; total: string }>(sql`
      select currency, count(*)::int as orders, sum(total_minor)::text as total
      from commerce_events
      where organisation_id = ${organisationId} and attributed_campaign_id = ${campaignId}
        and type = 'order_placed'
      group by currency`)
  ).rows;
  return {
    orders: rows.reduce((n, r) => n + r.orders, 0),
    revenue: Object.fromEntries(rows.map((r) => [r.currency, Number(r.total)])),
  };
}

/** Range bounds as timestamps: from 00:00 UTC on `from` to the end of `to`. */
const bounds = (from: string, to: string) => ({
  start: sql`(${from}::date)::timestamp at time zone 'UTC'`,
  end: sql`(${addDays(to, 1)}::date)::timestamp at time zone 'UTC'`,
});

export async function analyticsRoutes(app: FastifyInstance): Promise<void> {
  // Only SES reports deliveries; with an SMTP relay "delivered" is unknown.
  const providerReportsDelivery = app.config.DELIVERY_PROVIDER === 'ses';

  async function period(
    tx: Transaction,
    organisationId: string,
    from: string,
    to: string,
  ): Promise<AnalyticsPeriod> {
    const { start, end } = bounds(from, to);
    const [d] = (
      await tx.execute<{
        sent: number;
        delivered: number;
        hard: number;
        soft: number;
        complaints: number;
        unsubs: number;
        opens: number;
        clicks: number;
      }>(sql`
        select coalesce(sum(sent), 0)::int as sent, coalesce(sum(delivered), 0)::int as delivered,
          coalesce(sum(hard_bounces), 0)::int as hard, coalesce(sum(soft_bounces), 0)::int as soft,
          coalesce(sum(complaints), 0)::int as complaints, coalesce(sum(unsubscribes), 0)::int as unsubs,
          coalesce(sum(human_opens), 0)::int as opens, coalesce(sum(human_clicks), 0)::int as clicks
        from org_daily_stats
        where organisation_id = ${organisationId} and day between ${from}::date and ${to}::date`)
    ).rows;
    const [c] = (
      await tx.execute<{ campaigns: number; contacts: number; subs: number; unsubs: number }>(sql`
        select
          (select count(*) from campaigns where organisation_id = ${organisationId}
             and kind = 'regular' and started_at >= ${start} and started_at < ${end})::int as campaigns,
          (select count(*) from contacts where organisation_id = ${organisationId}
             and created_at >= ${start} and created_at < ${end})::int as contacts,
          (select count(*) from audience_memberships where organisation_id = ${organisationId}
             and subscribed_at >= ${start} and subscribed_at < ${end})::int as subs,
          (select count(*) from audience_memberships where organisation_id = ${organisationId}
             and unsubscribed_at >= ${start} and unsubscribed_at < ${end})::int as unsubs`)
    ).rows;
    const [k] = (
      await tx.execute<{
        sent: number;
        hard: number;
        soft: number;
        complaints: number;
        unsubs: number;
        opens: number;
        clicks: number;
      }>(sql`
        select coalesce(sum(s.sent), 0)::int as sent, coalesce(sum(s.hard_bounces), 0)::int as hard,
          coalesce(sum(s.soft_bounces), 0)::int as soft, coalesce(sum(s.complaints), 0)::int as complaints,
          coalesce(sum(s.unsubscribes), 0)::int as unsubs,
          coalesce(sum(s.opens_human_unique), 0)::int as opens,
          coalesce(sum(s.clicks_human_unique), 0)::int as clicks
        from campaigns c join campaign_stats s on s.campaign_id = c.id
        where c.organisation_id = ${organisationId} and s.organisation_id = ${organisationId}
          and c.kind = 'regular' and c.started_at >= ${start} and c.started_at < ${end}`)
    ).rows;
    const t = d!;
    return {
      from,
      to,
      sent: t.sent,
      delivered: t.delivered,
      hardBounces: t.hard,
      softBounces: t.soft,
      complaints: t.complaints,
      unsubscribes: t.unsubs,
      humanOpens: t.opens,
      humanClicks: t.clicks,
      campaignsSent: c!.campaigns,
      newContacts: c!.contacts,
      newSubscriptions: c!.subs,
      unsubscribedContacts: c!.unsubs,
      // Rates follow the campaigns that started in the period, each with its
      // own engagement so far. Daily opens and clicks can belong to earlier
      // campaigns, so dividing them by the period's sends could pass 100%.
      rates: engagementRates({
        sent: k!.sent,
        hardBounces: k!.hard,
        softBounces: k!.soft,
        complaints: k!.complaints,
        unsubscribes: k!.unsubs,
        opens: k!.opens,
        clicks: k!.clicks,
      }),
    };
  }

  app.get('/api/analytics/overview', reportLimit, async (request) => {
    const auth = await requireAuth(request);
    const range = parseInput(analyticsRangeSchema, request.query);
    const prev = previousRange(range);
    return inActiveOrganisation(
      app.db,
      auth,
      'analytics:read',
      async ({ tx, organisationId }): Promise<AnalyticsOverview> => {
        const org = organisationId;
        const current = await period(tx, org, range.from, range.to);
        const previous = await period(tx, org, prev.from, prev.to);
        const cur = bounds(range.from, range.to);
        const before = bounds(prev.from, prev.to);
        const revenue = {
          current: await revenueSummary(tx, org, cur.start, cur.end),
          previous: await revenueSummary(tx, org, before.start, before.end),
        };
        const [contacts] = (
          await tx.execute<{ total: number; active: number }>(sql`
            select (select count(*) from contacts where organisation_id = ${org})::int as total,
              (select count(distinct m.contact_id) from audience_memberships m
                 join contacts c on c.organisation_id = m.organisation_id and c.id = m.contact_id
                 where m.organisation_id = ${org} and m.status = 'subscribed'
                   and c.email_status = 'active')::int as active`)
        ).rows;
        const { start, end } = bounds(range.from, range.to);
        const daily = await tx.execute<{
          day: string;
          sent: number;
          opens: number;
          clicks: number;
          bounces: number;
          complaints: number;
          unsubs: number;
        }>(sql`
          select to_char(day, 'YYYY-MM-DD') as day, sent, human_opens as opens, human_clicks as clicks,
            hard_bounces + soft_bounces as bounces, complaints, unsubscribes as unsubs
          from org_daily_stats
          where organisation_id = ${org} and day between ${range.from}::date and ${range.to}::date`);
        const growth = await tx.execute<{ day: string; subs: number; unsubs: number }>(sql`
          select day, sum(subs)::int as subs, sum(unsubs)::int as unsubs from (
            select to_char((subscribed_at at time zone 'UTC')::date, 'YYYY-MM-DD') as day, 1 as subs, 0 as unsubs
            from audience_memberships
            where organisation_id = ${org} and subscribed_at >= ${start} and subscribed_at < ${end}
            union all
            select to_char((unsubscribed_at at time zone 'UTC')::date, 'YYYY-MM-DD'), 0, 1
            from audience_memberships
            where organisation_id = ${org} and unsubscribed_at >= ${start} and unsubscribed_at < ${end}
          ) g group by day`);
        const byDay = new Map<string, AnalyticsDay>();
        for (let i = 0; i < range.days; i += 1) {
          const day = addDays(range.from, i);
          byDay.set(day, {
            day,
            sent: 0,
            humanOpens: 0,
            humanClicks: 0,
            bounces: 0,
            complaints: 0,
            unsubscribes: 0,
            newSubscriptions: 0,
            unsubscribedContacts: 0,
          });
        }
        for (const r of daily.rows) {
          const e = byDay.get(r.day);
          if (e) {
            Object.assign(e, {
              sent: r.sent,
              humanOpens: r.opens,
              humanClicks: r.clicks,
              bounces: r.bounces,
              complaints: r.complaints,
              unsubscribes: r.unsubs,
            });
          }
        }
        for (const r of growth.rows) {
          const e = byDay.get(r.day);
          if (e) Object.assign(e, { newSubscriptions: r.subs, unsubscribedContacts: r.unsubs });
        }
        const campaigns = await campaignRows(
          tx,
          org,
          sql`c.started_at >= ${start} and c.started_at < ${end}`,
          10,
          providerReportsDelivery,
        );
        const activityRows = await tx.execute<{
          action: string;
          target_type: string | null;
          target_id: string | null;
          name: string | null;
          created_at: Date;
        }>(sql`
          select a.action, a.target_type, a.target_id, a.created_at,
            case a.target_type
              when 'campaign' then (select name from campaigns where organisation_id = ${org} and id::text = a.target_id)
              when 'sending_domain' then a.metadata->>'domain'
              when 'audience' then (select name from audiences where organisation_id = ${org} and id::text = a.target_id)
              when 'segment' then (select name from segments where organisation_id = ${org} and id::text = a.target_id)
              when 'automation' then (select name from automations where organisation_id = ${org} and id::text = a.target_id)
            end as name
          from audit_logs a
          where a.organisation_id = ${org}
            and a.action in (${sql.join(
              Object.keys(ACTIVITY).map((k) => sql`${k}`),
              sql`, `,
            )})
          order by a.created_at desc, a.id desc
          limit 12`);
        const activity: AnalyticsActivity[] = activityRows.rows.map((r) => ({
          action: r.action,
          label: ACTIVITY[r.action] ?? r.action,
          targetType: r.target_type,
          targetId: r.target_id,
          name: r.name,
          at: new Date(r.created_at).toISOString(),
        }));
        const [fresh] = (
          await tx.execute<{ at: Date | null }>(sql`
            select min(refreshed_at) as at from campaign_stats
            where organisation_id = ${org} and campaign_id in (
              select id from campaigns where organisation_id = ${org}
                and kind = 'regular' and started_at >= ${start} and started_at < ${end})`)
        ).rows;
        return {
          current,
          previous,
          contacts: { total: contacts!.total, activeSubscribers: contacts!.active },
          days: [...byDay.values()],
          campaigns,
          activity,
          automations: await automationActivity(tx, org, cur, before),
          revenue,
          refreshedAt: fresh?.at ? new Date(fresh.at).toISOString() : null,
        };
      },
    );
  });

  /** Campaigns started in a range, with their figures, newest first (at most 200). */
  app.get('/api/analytics/campaigns', reportLimit, async (request) => {
    const auth = await requireAuth(request);
    const range = parseInput(analyticsRangeSchema, request.query);
    return inActiveOrganisation(app.db, auth, 'analytics:read', async ({ tx, organisationId }) => {
      const { start, end } = bounds(range.from, range.to);
      return {
        campaigns: await campaignRows(
          tx,
          organisationId,
          sql`c.started_at >= ${start} and c.started_at < ${end}`,
          200,
          providerReportsDelivery,
        ),
      };
    });
  });

  app.get('/api/analytics/compare', reportLimit, async (request) => {
    const auth = await requireAuth(request);
    const { ids } = parseInput(campaignCompareSchema, request.query);
    return inActiveOrganisation(app.db, auth, 'analytics:read', async ({ tx, organisationId }) => {
      const rows = await campaignRows(
        tx,
        organisationId,
        sql`c.id in (${sql.join(
          ids.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`,
        ids.length,
        providerReportsDelivery,
      );
      // In the order asked for; campaigns of other organisations are simply absent.
      return { campaigns: ids.map((id) => rows.find((r) => r.id === id)).filter(Boolean) };
    });
  });

  app.get('/api/analytics/audiences', reportLimit, async (request) => {
    const auth = await requireAuth(request);
    const range = parseInput(analyticsRangeSchema, request.query);
    return inActiveOrganisation(app.db, auth, 'analytics:read', async ({ tx, organisationId }) => {
      const org = organisationId;
      const { start, end } = bounds(range.from, range.to);
      const rows = await tx.execute<{
        id: string;
        name: string;
        subscribed: number;
        pending: number;
        unsubscribed: number;
        new_subs: number;
        period_unsubs: number;
        campaigns: number;
        accepted: number;
        opens: number;
        clicks: number;
      }>(sql`
        select a.id, a.name,
          (select count(*) from audience_memberships m where m.organisation_id = ${org} and m.audience_id = a.id and m.status = 'subscribed')::int as subscribed,
          (select count(*) from audience_memberships m where m.organisation_id = ${org} and m.audience_id = a.id and m.status = 'pending')::int as pending,
          (select count(*) from audience_memberships m where m.organisation_id = ${org} and m.audience_id = a.id and m.status = 'unsubscribed')::int as unsubscribed,
          (select count(*) from audience_memberships m where m.organisation_id = ${org} and m.audience_id = a.id
             and m.subscribed_at >= ${start} and m.subscribed_at < ${end})::int as new_subs,
          (select count(*) from audience_memberships m where m.organisation_id = ${org} and m.audience_id = a.id
             and m.unsubscribed_at >= ${start} and m.unsubscribed_at < ${end})::int as period_unsubs,
          coalesce(k.campaigns, 0)::int as campaigns, coalesce(k.accepted, 0)::int as accepted,
          coalesce(k.opens, 0)::int as opens, coalesce(k.clicks, 0)::int as clicks
        from audiences a
        left join (
          select c.audience_id, count(*) as campaigns,
            sum(greatest(s.sent - s.hard_bounces - s.soft_bounces, 0)) as accepted,
            sum(s.opens_human_unique) as opens, sum(s.clicks_human_unique) as clicks
          from campaigns c join campaign_stats s on s.campaign_id = c.id
          where c.organisation_id = ${org} and c.kind = 'regular' and c.started_at >= ${start} and c.started_at < ${end}
          group by c.audience_id
        ) k on k.audience_id = a.id
        where a.organisation_id = ${org}
        order by a.name`);
      const audiences: AudienceReportRow[] = rows.rows.map((r) => ({
        id: r.id,
        name: r.name,
        subscribed: r.subscribed,
        pending: r.pending,
        unsubscribed: r.unsubscribed,
        newSubscriptions: r.new_subs,
        unsubscribesInPeriod: r.period_unsubs,
        campaignsSent: r.campaigns,
        openRate: rate(r.opens, r.accepted),
        clickRate: rate(r.clicks, r.accepted),
      }));
      return { audiences };
    });
  });

  async function report(
    tx: Transaction,
    organisationId: string,
    id: string,
  ): Promise<CampaignReport> {
    const [campaign] = (
      await tx.execute<{
        name: string;
        status: CampaignStatus;
        started_at: Date | null;
        completed_at: Date | null;
        track_opens: boolean;
        track_clicks: boolean;
      }>(sql`select name, status, started_at, completed_at, track_opens, track_clicks
             from campaigns where organisation_id = ${organisationId} and id = ${id}`)
    ).rows;
    if (!campaign) throw notFound('Campaign not found.');
    if (!campaign.started_at) {
      throw new AppError(409, 'NOT_SENT', 'This campaign has not started sending yet.');
    }
    const read = async () =>
      (
        await tx.execute<StatsRow & { pending: boolean }>(sql`
          select s.*, exists (
            select 1 from analytics_dirty d
            where d.organisation_id = ${organisationId} and d.campaign_id = ${id}
          ) as pending
          from campaign_stats s
          where s.organisation_id = ${organisationId} and s.campaign_id = ${id}`)
      ).rows[0];
    let stats = await read();
    // Compute now when there are no figures yet (just started sending), or
    // when something happened since and the figures are over a few seconds
    // old: the rollup would otherwise take up to five minutes. The age limit
    // bounds the cost of reloading a large campaign's report. The dirty mark
    // stays for the rollup, which also updates the daily figures.
    const stale =
      stats?.pending &&
      Date.now() - new Date(stats.refreshed_at).getTime() > REPORT_REFRESH_AFTER_MS;
    if (!stats || stale) {
      // One viewer computes; others viewing at the same moment are served the
      // figures there are (or wait for the first computation).
      const [lock] = (
        await tx.execute<{ got: boolean }>(
          sql`select pg_try_advisory_xact_lock(hashtextextended(${`report:${id}`}, 0)) as got`,
        )
      ).rows;
      if (lock?.got || !stats) {
        await refreshCampaignStats(tx, organisationId, id);
        stats = await read();
      }
    }
    const s = stats!;
    return {
      campaignId: id,
      name: campaign.name,
      status: campaign.status,
      startedAt: new Date(campaign.started_at).toISOString(),
      completedAt: campaign.completed_at ? new Date(campaign.completed_at).toISOString() : null,
      trackOpens: campaign.track_opens,
      trackClicks: campaign.track_clicks,
      refreshedAt: new Date(s.refreshed_at).toISOString(),
      recipients: s.recipients,
      failed: s.failed,
      skipped: s.skipped,
      totals: {
        ...totalsOf(s, providerReportsDelivery),
        opensTotal: s.opens_total,
        clicksTotal: s.clicks_total,
      },
      rates: ratesOf(s),
      links: s.links,
      devices: s.devices,
      clients: s.clients,
      timeline: s.timeline,
      ...(await campaignRevenue(tx, organisationId, id)),
    };
  }

  app.get('/api/campaigns/:id/report', reportLimit, async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    return inActiveOrganisation(app.db, auth, 'analytics:read', ({ tx, organisationId }) =>
      report(tx, organisationId, id),
    );
  });

  /** The report as CSV: the summary, then link performance. */
  app.get('/api/campaigns/:id/report.csv', exportLimit, async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const r = await inActiveOrganisation(app.db, auth, 'analytics:read', ({ tx, organisationId }) =>
      report(tx, organisationId, id),
    );
    const pct = (v: number | null) => (v === null ? '' : (v * 100).toFixed(2));
    const lines = [
      csvLine(['metric', 'value']),
      csvLine(['campaign', r.name]),
      csvLine(['started_at', r.startedAt]),
      csvLine(['figures_as_of', r.refreshedAt]),
      csvLine(['recipients', r.recipients]),
      csvLine(['sent', r.totals.sent]),
      csvLine(['delivered_reported_by_provider', r.totals.delivered ?? '']),
      csvLine(['hard_bounces', r.totals.hardBounces]),
      csvLine(['soft_bounces', r.totals.softBounces]),
      csvLine(['complaints', r.totals.complaints]),
      csvLine(['unsubscribes', r.totals.unsubscribes]),
      csvLine(['unique_opens_all_measured', r.totals.opensUnique]),
      csvLine(['unique_opens_people_estimated', r.totals.opensHumanUnique]),
      csvLine(['total_opens', r.totals.opensTotal]),
      csvLine(['unique_clicks_all_measured', r.totals.clicksUnique]),
      csvLine(['unique_clicks_people_estimated', r.totals.clicksHumanUnique]),
      csvLine(['total_clicks', r.totals.clicksTotal]),
      csvLine(['open_rate_percent_estimated', pct(r.rates.openRate)]),
      csvLine(['click_rate_percent_estimated', pct(r.rates.clickRate)]),
      csvLine(['bounce_rate_percent', pct(r.rates.bounceRate)]),
      csvLine(['complaint_rate_percent', pct(r.rates.complaintRate)]),
      csvLine(['unsubscribe_rate_percent', pct(r.rates.unsubscribeRate)]),
      '\r\n',
      csvLine(['link', 'clicks', 'unique_clicks', 'unique_clicks_people_estimated']),
      ...r.links.map((l) => csvLine([l.url, l.clicks, l.uniqueClicks, l.humanUniqueClicks])),
    ];
    return reply
      .header('content-disposition', `attachment; filename="campaign-report-${id}.csv"`)
      .header('cache-control', 'no-store')
      .type('text/csv; charset=utf-8')
      .send(`\uFEFF${lines.join('')}`);
  });

  /** Each recipient's outcome and engagement (personal data: `contacts:export`, audited). */
  app.get('/api/campaigns/:id/activity.csv', exportLimit, async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const PAGE = 1000;
    type Row = {
      id: number;
      email: string | null;
      status: string;
      failure: string | null;
      sent_at: Date | null;
      delivered_at: Date | null;
      bounced_at: Date | null;
      bounce_type: string | null;
      complained_at: Date | null;
      unsubscribed_at: Date | null;
      opened_at: Date | null;
      human_opened_at: Date | null;
      open_count: number;
      clicked_at: Date | null;
      human_clicked_at: Date | null;
      click_count: number;
    };
    let first = true;
    const page = (after: number) =>
      inActiveOrganisation(
        app.db,
        auth,
        'contacts:export',
        async ({ tx, organisationId, role }) => {
          if (!hasPermission(role, 'analytics:read')) throw forbidden();
          if (first) {
            const [c] = (
              await tx.execute<{ id: string }>(
                sql`select id from campaigns where organisation_id = ${organisationId} and id = ${id}`,
              )
            ).rows;
            if (!c) throw notFound('Campaign not found.');
            await recordAudit(tx, {
              organisationId,
              actorUserId: auth.user.id,
              action: 'campaign.activity_exported',
              targetType: 'campaign',
              targetId: id,
              metadata: {},
              ipAddress: clientMeta(request).ipAddress,
            });
            first = false;
          }
          return (
            await tx.execute<Row>(sql`
            select r.id, c.email, r.status, r.failure, r.sent_at, r.delivered_at, r.bounced_at,
              r.bounce_type, r.complained_at, r.unsubscribed_at, r.opened_at, r.human_opened_at,
              r.open_count, r.clicked_at, r.human_clicked_at, r.click_count
            from campaign_recipients r
            left join contacts c on c.organisation_id = r.organisation_id and c.id = r.contact_id
            where r.organisation_id = ${organisationId} and r.campaign_id = ${id} and r.id > ${after}
            order by r.id
            limit ${PAGE}`)
          ).rows;
        },
      );
    const iso = (d: Date | null) => (d ? new Date(d).toISOString() : '');
    // The first page runs before any bytes are sent: refusals are normal errors.
    const initial = await page(0);
    async function* body() {
      yield `\uFEFF${csvLine([
        'email',
        'status',
        'failure',
        'sent_at',
        'delivered_at',
        'bounced_at',
        'bounce_type',
        'complained_at',
        'unsubscribed_at',
        'first_opened_at',
        'opened_by_person_estimated',
        'opens',
        'first_clicked_at',
        'clicked_by_person_estimated',
        'clicks',
      ])}`;
      let rows = initial;
      for (;;) {
        for (const r of rows) {
          yield csvLine([
            r.email ?? '(contact deleted)',
            r.status,
            r.failure,
            iso(r.sent_at),
            iso(r.delivered_at),
            iso(r.bounced_at),
            r.bounce_type,
            iso(r.complained_at),
            iso(r.unsubscribed_at),
            iso(r.opened_at),
            r.human_opened_at ? 'yes' : 'no',
            r.open_count,
            iso(r.clicked_at),
            r.human_clicked_at ? 'yes' : 'no',
            r.click_count,
          ]);
        }
        const last = rows[rows.length - 1];
        if (!last || rows.length < PAGE) return;
        rows = await page(Number(last.id));
      }
    }
    return reply
      .header('content-disposition', `attachment; filename="campaign-activity-${id}.csv"`)
      .header('cache-control', 'no-store')
      .type('text/csv; charset=utf-8')
      .send(Readable.from(body()));
  });

  /** Campaign performance in a range as CSV. */
  app.get('/api/analytics/campaigns.csv', exportLimit, async (request, reply) => {
    const auth = await requireAuth(request);
    const range = parseInput(analyticsRangeSchema, request.query);
    const rows = await inActiveOrganisation(
      app.db,
      auth,
      'analytics:read',
      ({ tx, organisationId }) => {
        const { start, end } = bounds(range.from, range.to);
        return campaignRows(
          tx,
          organisationId,
          sql`c.started_at >= ${start} and c.started_at < ${end}`,
          200,
          providerReportsDelivery,
        );
      },
    );
    const pct = (v: number | null) => (v === null ? '' : (v * 100).toFixed(2));
    const lines = [
      csvLine([
        'campaign',
        'started_at',
        'audience',
        'sent',
        'hard_bounces',
        'soft_bounces',
        'complaints',
        'unsubscribes',
        'unique_opens_people_estimated',
        'unique_clicks_people_estimated',
        'open_rate_percent',
        'click_rate_percent',
        'bounce_rate_percent',
        'unsubscribe_rate_percent',
      ]),
      ...rows.map((r) =>
        csvLine([
          r.name,
          r.startedAt,
          r.audienceName,
          r.totals.sent,
          r.totals.hardBounces,
          r.totals.softBounces,
          r.totals.complaints,
          r.totals.unsubscribes,
          r.totals.opensHumanUnique,
          r.totals.clicksHumanUnique,
          pct(r.rates.openRate),
          pct(r.rates.clickRate),
          pct(r.rates.bounceRate),
          pct(r.rates.unsubscribeRate),
        ]),
      ),
    ];
    return reply
      .header(
        'content-disposition',
        `attachment; filename="campaigns-${range.from}-to-${range.to}.csv"`,
      )
      .header('cache-control', 'no-store')
      .type('text/csv; charset=utf-8')
      .send(`\uFEFF${lines.join('')}`);
  });
}
