/**
 * The analytics rollup (ADR-0012), every 5 minutes: campaigns whose figures
 * changed (opens, clicks, provider events, unsubscribes), plus campaigns in
 * delivery or just finished, are recomputed into `campaign_stats`, and each
 * affected organisation's recent days into `org_daily_stats`. Dashboards read
 * only these tables.
 */
import { sql } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { withTenant } from '../db/tenant.js';
import {
  dailyStatsFrom,
  refreshCampaignStats,
  refreshDailyStats,
} from '../modules/analytics/stats.js';

export interface RollupOutcome {
  campaigns: number;
  organisations: number;
  failed: number;
}

const BATCH = 500;

export async function handleAnalyticsRollup(db: Database): Promise<RollupOutcome> {
  const dirty = await db.execute<{ organisation_id: string; campaign_id: string }>(
    sql`select * from app_dirty_campaigns(${BATCH})`,
  );
  const active = await db.execute<{ organisation_id: string; campaign_id: string }>(
    sql`select * from app_campaigns_for_rollup(${BATCH})`,
  );
  const byOrg = new Map<string, Set<string>>();
  for (const r of [...dirty.rows, ...active.rows]) {
    const set = byOrg.get(r.organisation_id) ?? new Set<string>();
    set.add(r.campaign_id);
    byOrg.set(r.organisation_id, set);
  }

  let failed = 0;
  let campaigns = 0;
  let firstError: unknown = null;
  for (const [organisationId, listed] of byOrg) {
    try {
      await withTenant(db, { organisationId, userId: null }, async (tx) => {
        // Take the organisation's marks in this transaction: they are removed
        // only if every refresh below commits. A failure or a killed worker
        // rolls the delete back and the next run tries again. Events arriving
        // meanwhile wait for the commit, then mark the campaign afresh.
        const taken = await tx.execute<{ campaign_id: string }>(
          sql`delete from analytics_dirty where organisation_id = ${organisationId} returning campaign_id`,
        );
        const ids = new Set([...listed, ...taken.rows.map((r) => r.campaign_id)]);
        for (const campaignId of ids) {
          await refreshCampaignStats(tx, organisationId, campaignId);
        }
        await refreshDailyStats(tx, organisationId, await dailyStatsFrom(tx, organisationId));
        campaigns += ids.size;
      });
    } catch (err) {
      // The marks are still there; carry on with the other organisations.
      failed += 1;
      firstError ??= err;
    }
  }
  if (firstError) throw firstError;
  return { campaigns, organisations: byOrg.size, failed };
}
