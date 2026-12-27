/**
 * A/B tests (ADR-0027). A random sample of a campaign's recipients is split
 * evenly between versions of the subject line and sender name when it is
 * queued; everyone else is `held`. At the decision time (or when a person
 * chooses), the winning version is given to the held recipients and they are
 * released to delivery.
 */
import { sql } from 'drizzle-orm';
import { AB_VERSION_NAMES, type AbMetric, type AbVersionResult } from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import { recordAudit } from '../../lib/audit.js';

/** The sample's results for each version (index 0 is A). */
export async function abResults(
  tx: Transaction,
  organisationId: string,
  campaignId: string,
  versions: number,
): Promise<AbVersionResult[]> {
  const rows = await tx.execute<{
    variant: number;
    recipients: number;
    sent: number;
    opened: number;
    clicked: number;
  }>(sql`
    select variant,
           count(*)::int as recipients,
           count(*) filter (where status = 'sent')::int as sent,
           count(human_opened_at)::int as opened,
           count(human_clicked_at)::int as clicked
    from campaign_recipients
    where organisation_id = ${organisationId} and campaign_id = ${campaignId} and ab_sample
    group by variant`);
  const byVariant = new Map(rows.rows.map((r) => [Number(r.variant), r]));
  return Array.from({ length: versions }, (_, i) => {
    const r = byVariant.get(i);
    return {
      recipients: r?.recipients ?? 0,
      sent: r?.sent ?? 0,
      opened: r?.opened ?? 0,
      clicked: r?.clicked ?? 0,
    };
  });
}

/** The rate a test is decided by: people who opened (or clicked) of those sent. */
export function abRate(result: AbVersionResult, metric: AbMetric): number {
  if (result.sent === 0) return 0;
  return (metric === 'opens' ? result.opened : result.clicked) / result.sent;
}

/** The best rate wins; a tie goes to the earlier version (A before B). */
export function pickAbWinner(results: AbVersionResult[], metric: AbMetric): number {
  let best = 0;
  for (let i = 1; i < results.length; i++) {
    if (abRate(results[i]!, metric) > abRate(results[best]!, metric)) best = i;
  }
  return best;
}

/**
 * Record the winner, and the sample's results that decided it. The held
 * recipients are then claimed by delivery in batches with this version
 * (never rewritten all at once). The caller holds the campaign's row lock
 * and has checked it is undecided.
 */
export async function chooseAbWinner(
  tx: Transaction,
  args: {
    organisationId: string;
    campaignId: string;
    winner: number;
    byPerson: boolean;
    actorUserId: string | null;
    results: AbVersionResult[];
    ipAddress?: string | null;
    rates?: number[];
  },
): Promise<number> {
  await tx.execute(sql`
    update campaigns
    set ab_winner = ${args.winner}, ab_decided_at = now(), ab_winner_by_person = ${args.byPerson},
        ab_results = ${JSON.stringify(args.results)}::jsonb, updated_at = now()
    where organisation_id = ${args.organisationId} and id = ${args.campaignId}`);
  const [held] = (
    await tx.execute<{ n: number }>(sql`
      select count(*)::int as n from campaign_recipients
      where organisation_id = ${args.organisationId} and campaign_id = ${args.campaignId}
        and status = 'held'`)
  ).rows;
  const count = held?.n ?? 0;
  await recordAudit(tx, {
    organisationId: args.organisationId,
    actorUserId: args.actorUserId,
    action: 'campaign.ab_winner_chosen',
    targetType: 'campaign',
    targetId: args.campaignId,
    metadata: {
      version: AB_VERSION_NAMES[args.winner] ?? String(args.winner),
      byPerson: args.byPerson,
      released: count,
      ...(args.rates ? { rates: args.rates.map((r) => Math.round(r * 10000) / 10000) } : {}),
    },
    ipAddress: args.ipAddress ?? null,
  });
  return count;
}
