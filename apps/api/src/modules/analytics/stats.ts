/**
 * Analytics rollup computations (ADR-0012). Each runs under the
 * organisation's RLS context and reads one campaign's rows (campaign stats)
 * or one organisation's recent days through partial indexes (daily stats),
 * so the cost follows the activity, never the whole database.
 */
import { sql } from 'drizzle-orm';
import { ANALYTICS_LIMITS, addDays } from '@mailora/shared';
import type { Transaction } from '../../db/client.js';

/** Recompute one campaign's figures into `campaign_stats`. */
export async function refreshCampaignStats(
  tx: Transaction,
  organisationId: string,
  campaignId: string,
): Promise<void> {
  const org = organisationId;
  const c = campaignId;
  await tx.execute(sql`
    with r as (
      select
        count(*)::int as recipients,
        count(*) filter (where status = 'sent')::int as sent,
        count(delivered_at)::int as delivered,
        count(*) filter (where status = 'failed')::int as failed,
        count(*) filter (where status = 'skipped')::int as skipped,
        count(*) filter (where bounce_type = 'hard')::int as hard_bounces,
        count(*) filter (where bounce_type = 'soft')::int as soft_bounces,
        count(complained_at)::int as complaints,
        count(unsubscribed_at)::int as unsubscribes,
        count(opened_at)::int as opens_unique,
        count(human_opened_at)::int as opens_human_unique,
        coalesce(sum(open_count), 0)::int as opens_total,
        count(clicked_at)::int as clicks_unique,
        count(human_clicked_at)::int as clicks_human_unique,
        coalesce(sum(click_count), 0)::int as clicks_total
      from campaign_recipients
      where organisation_id = ${org} and campaign_id = ${c}
    ),
    clicks as (
      select link_idx,
        count(*)::int as clicks,
        count(distinct recipient_id)::int as unique_clicks,
        count(distinct recipient_id) filter (where agent = 'person')::int as human_unique
      from email_events
      where organisation_id = ${org} and campaign_id = ${c} and kind = 'click'
      group by link_idx
    ),
    links as (
      select coalesce(jsonb_agg(jsonb_build_object(
          'idx', l.idx, 'url', l.url,
          'clicks', coalesce(k.clicks, 0),
          'uniqueClicks', coalesce(k.unique_clicks, 0),
          'humanUniqueClicks', coalesce(k.human_unique, 0))
        order by coalesce(k.clicks, 0) desc, l.idx), '[]'::jsonb) as v
      from campaign_links l left join clicks k on k.link_idx = l.idx
      where l.organisation_id = ${org} and l.campaign_id = ${c}
    ),
    devices as (
      select coalesce(jsonb_object_agg(device, n), '{}'::jsonb) as v from (
        select device, count(distinct recipient_id)::int as n from email_events
        where organisation_id = ${org} and campaign_id = ${c} and kind = 'open' and agent = 'person'
        group by device) d
    ),
    clients as (
      -- Apple's privacy proxy opens on behalf of Apple Mail readers: counted as Apple Mail.
      select coalesce(jsonb_object_agg(client, n), '{}'::jsonb) as v from (
        select client, count(distinct recipient_id)::int as n from email_events
        where organisation_id = ${org} and campaign_id = ${c} and kind = 'open'
          and agent in ('person', 'privacy_proxy')
        group by client) d
    ),
    countries as (
      -- People only: a privacy proxy's or scanner's address is not the reader's.
      select coalesce(jsonb_object_agg(country, n), '{}'::jsonb) as v from (
        select country, count(distinct recipient_id)::int as n from email_events
        where organisation_id = ${org} and campaign_id = ${c} and agent = 'person'
          and country is not null
        group by country) d
    ),
    started as (
      select started_at from campaigns where organisation_id = ${org} and id = ${c}
    ),
    hours as (
      select h, sum(o)::int as opens, sum(k)::int as clicks from (
        select date_trunc('hour', human_opened_at) as h, 1 as o, 0 as k
        from campaign_recipients, started
        where organisation_id = ${org} and campaign_id = ${c} and human_opened_at is not null
          and human_opened_at < started.started_at + make_interval(hours => ${ANALYTICS_LIMITS.timelineHours})
        union all
        select date_trunc('hour', human_clicked_at), 0, 1
        from campaign_recipients, started
        where organisation_id = ${org} and campaign_id = ${c} and human_clicked_at is not null
          and human_clicked_at < started.started_at + make_interval(hours => ${ANALYTICS_LIMITS.timelineHours})
      ) e group by h
    ),
    timeline as (
      select coalesce(jsonb_agg(jsonb_build_object(
          'hour', to_char(h at time zone 'UTC', 'YYYY-MM-DD"T"HH24:00:00"Z"'),
          'opens', opens, 'clicks', clicks) order by h), '[]'::jsonb) as v
      from hours
    )
    insert into campaign_stats as s (
      campaign_id, organisation_id, refreshed_at, recipients, sent, delivered, failed, skipped,
      hard_bounces, soft_bounces, complaints, unsubscribes, opens_unique, opens_human_unique,
      opens_total, clicks_unique, clicks_human_unique, clicks_total, links, devices, clients, countries,
      timeline)
    select ${c}, ${org}, now(), r.recipients, r.sent, r.delivered, r.failed, r.skipped,
      r.hard_bounces, r.soft_bounces, r.complaints, r.unsubscribes, r.opens_unique,
      r.opens_human_unique, r.opens_total, r.clicks_unique, r.clicks_human_unique, r.clicks_total,
      links.v, devices.v, clients.v, countries.v, timeline.v
    from r, links, devices, clients, countries, timeline
    on conflict (campaign_id) do update set
      refreshed_at = excluded.refreshed_at, recipients = excluded.recipients,
      sent = excluded.sent, delivered = excluded.delivered, failed = excluded.failed,
      skipped = excluded.skipped, hard_bounces = excluded.hard_bounces,
      soft_bounces = excluded.soft_bounces, complaints = excluded.complaints,
      unsubscribes = excluded.unsubscribes, opens_unique = excluded.opens_unique,
      opens_human_unique = excluded.opens_human_unique, opens_total = excluded.opens_total,
      clicks_unique = excluded.clicks_unique, clicks_human_unique = excluded.clicks_human_unique,
      clicks_total = excluded.clicks_total, links = excluded.links, devices = excluded.devices,
      clients = excluded.clients, countries = excluded.countries, timeline = excluded.timeline`);
}

type DayColumn =
  | 'sent_at'
  | 'delivered_at'
  | 'bounced_at'
  | 'complained_at'
  | 'unsubscribed_at'
  | 'human_opened_at'
  | 'human_clicked_at';

/**
 * Recompute an organisation's daily figures from `fromDay` to today (UTC).
 * Events count on the day they happened (a bounce reported today counts
 * today, whatever day the email went out).
 */
export async function refreshDailyStats(
  tx: Transaction,
  organisationId: string,
  fromDay: string,
): Promise<void> {
  const org = organisationId;
  const since = sql`(${fromDay}::date)::timestamp at time zone 'UTC'`;
  // Column names are fixed constants below (never input), so sql.raw is safe.
  const q = (column: DayColumn, bounceType?: 'hard' | 'soft') => sql`
    select (${sql.raw(column)} at time zone 'UTC')::date as day, count(*)::int as n
    from campaign_recipients
    where organisation_id = ${org} and ${sql.raw(column)} >= ${since}
      ${bounceType ? sql`and bounce_type = ${bounceType}` : sql``}
    group by 1`;
  await tx.execute(sql`
    insert into org_daily_stats as s (organisation_id, day, sent, delivered, hard_bounces,
      soft_bounces, complaints, unsubscribes, human_opens, human_clicks)
    select ${org}, d.day::date,
      coalesce(sent.n, 0), coalesce(delivered.n, 0), coalesce(hard.n, 0), coalesce(soft.n, 0),
      coalesce(complaints.n, 0), coalesce(unsubs.n, 0), coalesce(opens.n, 0), coalesce(clicks.n, 0)
    from generate_series(${fromDay}::date, (now() at time zone 'UTC')::date, interval '1 day') as d(day)
    left join (${q('sent_at')}) sent on sent.day = d.day::date
    left join (${q('delivered_at')}) delivered on delivered.day = d.day::date
    left join (${q('bounced_at', 'hard')}) hard on hard.day = d.day::date
    left join (${q('bounced_at', 'soft')}) soft on soft.day = d.day::date
    left join (${q('complained_at')}) complaints on complaints.day = d.day::date
    left join (${q('unsubscribed_at')}) unsubs on unsubs.day = d.day::date
    left join (${q('human_opened_at')}) opens on opens.day = d.day::date
    left join (${q('human_clicked_at')}) clicks on clicks.day = d.day::date
    on conflict (organisation_id, day) do update set
      sent = excluded.sent, delivered = excluded.delivered,
      hard_bounces = excluded.hard_bounces, soft_bounces = excluded.soft_bounces,
      complaints = excluded.complaints, unsubscribes = excluded.unsubscribes,
      human_opens = excluded.human_opens, human_clicks = excluded.human_clicks`);
}

/**
 * The first day to recompute for an organisation: the last week normally, or
 * back to its first send (at most a year) the first time.
 */
export async function dailyStatsFrom(tx: Transaction, organisationId: string): Promise<string> {
  const today = new Date().toISOString().slice(0, 10);
  const week = addDays(today, -7);
  const [row] = (
    await tx.execute<{ has: boolean; first: string | null }>(sql`
      select exists (select 1 from org_daily_stats where organisation_id = ${organisationId}) as has,
        (select to_char((min(sent_at) at time zone 'UTC')::date, 'YYYY-MM-DD')
           from campaign_recipients where organisation_id = ${organisationId} and sent_at is not null) as first`)
  ).rows;
  if (row?.has || !row?.first) return week;
  const yearAgo = addDays(today, -(ANALYTICS_LIMITS.maxRangeDays - 1));
  return row.first < yearAgo ? yearAgo : row.first < week ? row.first : week;
}
