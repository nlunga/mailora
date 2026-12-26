/**
 * Monthly usage counters (ADR-0016): emails sent and API requests, per
 * organisation and calendar month (UTC).
 */
import { sql } from 'drizzle-orm';
import { usagePeriod } from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import { countUsage, limitOf, noteUsageLevel, type PlanRecord } from './entitlements.js';

/** Emails the plan still allows this month (Infinity without a limit). */
export async function emailsLeft(
  tx: Transaction,
  organisationId: string,
): Promise<{ left: number; limit: number | null; plan: PlanRecord }> {
  const { limit, plan } = await limitOf(tx, organisationId, 'monthlyEmails');
  if (limit === null) return { left: Number.POSITIVE_INFINITY, limit, plan };
  const used = await countUsage(tx, organisationId, 'monthlyEmails');
  return { left: Math.max(0, limit - used), limit, plan };
}

/** Count sent emails (same transaction as recording them) and note warning levels. */
export async function addEmailsSent(
  tx: Transaction,
  organisationId: string,
  sent: number,
): Promise<void> {
  if (sent <= 0) return;
  const [row] = (
    await tx.execute<{ total: number }>(sql`
      insert into organisation_usage (organisation_id, period, emails_sent)
      values (${organisationId}, ${usagePeriod()}, ${sent})
      on conflict (organisation_id, period)
      do update set emails_sent = organisation_usage.emails_sent + excluded.emails_sent
      returning emails_sent as total`)
  ).rows;
  const { limit } = await limitOf(tx, organisationId, 'monthlyEmails');
  await noteUsageLevel(tx, organisationId, 'monthlyEmails', row?.total ?? sent, limit);
}

/**
 * Count one API request and say whether it is within the month's limit. The
 * request that reaches the limit is the last one allowed. Counted in its own
 * row, so API calls never wait for a delivery batch's transaction.
 */
export async function takeApiRequest(
  tx: Transaction,
  organisationId: string,
): Promise<{ allowed: boolean; limit: number | null; plan: PlanRecord }> {
  const { limit, plan } = await limitOf(tx, organisationId, 'monthlyApiRequests');
  if (limit === 0) return { allowed: false, limit, plan };
  const [row] = (
    await tx.execute<{ total: number }>(sql`
      insert into organisation_api_usage (organisation_id, period, requests)
      values (${organisationId}, ${usagePeriod()}, 1)
      on conflict (organisation_id, period)
      do update set requests = organisation_api_usage.requests + 1
      where ${limit === null} or organisation_api_usage.requests < ${limit ?? 0}
      returning requests as total`)
  ).rows;
  // No row back: the guarded update did not run, so the limit was reached.
  return { allowed: row !== undefined, limit, plan };
}
