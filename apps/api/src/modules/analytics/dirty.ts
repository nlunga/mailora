/**
 * Marking a campaign's figures as changed (ADR-0012). The analytics rollup
 * recomputes marked campaigns every few minutes. Insert-if-absent: marking a
 * campaign already marked costs one index lookup and takes no row lock.
 */
import { sql } from 'drizzle-orm';
import type { Transaction } from '../../db/client.js';

export async function markCampaignChanged(
  tx: Transaction,
  organisationId: string,
  campaignId: string,
): Promise<void> {
  await tx.execute(
    sql`insert into analytics_dirty (organisation_id, campaign_id)
        values (${organisationId}, ${campaignId})
        on conflict (campaign_id) do nothing`,
  );
}
