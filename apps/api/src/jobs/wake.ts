/**
 * Bring a campaign's delivery forward: queue a run, and move a run that waits
 * for a retry (ADR-0010) to now. Retries stay at their own time: a run claims
 * only recipients that are due.
 */
import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import type { Transaction } from '../db/client.js';
import { QUEUES, type CampaignDeliveryJob } from './queue.js';
import { transactionExecutor } from './tx-executor.js';

export async function wakeDelivery(
  jobs: FastifyInstance['jobs'],
  tx: Transaction,
  organisationId: string,
  campaignId: string,
): Promise<void> {
  const job: CampaignDeliveryJob = { organisationId, campaignId };
  await jobs.send(QUEUES.campaignDelivery.name, job, {
    singletonKey: campaignId,
    db: transactionExecutor(tx),
  });
  await tx.execute(sql`
    update pgboss.job set start_after = now(), data = data - 'outages'
    where name = ${QUEUES.campaignDelivery.name} and singleton_key = ${campaignId}
      and state = 'created' and start_after > now()`);
}
