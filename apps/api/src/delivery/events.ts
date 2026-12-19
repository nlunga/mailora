/**
 * Provider events applied to campaign results and contacts (ADR-0010).
 *
 * - Delivery: the recipient's `delivered_at`.
 * - Bounce: `bounced_at` and the kind. A permanent (hard) bounce also marks
 *   the contact's address `bounced`, so nothing more is sent to it.
 *   Temporary (soft) bounces are recorded only.
 * - Complaint: `complained_at`, and the address becomes `suppressed`.
 * - Reject: the provider dropped the message after accepting it (`failed`).
 *
 * Each change applies once however often the provider repeats the event
 * (conditional updates), so contact history gets one entry per change.
 *
 * Locks are taken contact first, then the recipient row, the same order as
 * unsubscribing and deleting a contact, so they never deadlock each other.
 */
import { and, eq, sql } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { campaignRecipients, contacts } from '../db/schema/index.js';
import { withTenant } from '../db/tenant.js';
import { markCampaignChanged } from '../modules/analytics/dirty.js';
import { recordContactEvents } from '../modules/contacts/service.js';
import type { SesEvent } from './sns.js';

/** `retry`: no match yet for mail sent moments ago; the caller asks SNS to send it again. */
export type EventOutcome = 'applied' | 'duplicate' | 'unmatched' | 'ignored' | 'retry';

/**
 * A send is recorded right after the provider accepts it, but an immediate
 * bounce can still race that write. Events this recent that match nothing are
 * retried (SNS redelivers after about 20 seconds) rather than dropped.
 */
export const RECENT_EVENT_MS = 2 * 60_000;

async function findRecipient(db: Database, messageIds: string[]) {
  for (const id of messageIds) {
    const result = await db.execute<{
      organisation_id: string;
      campaign_id: string;
      recipient_id: string | number;
    }>(sql`select * from app_find_campaign_recipient(${id})`);
    const row = result.rows[0];
    if (row) {
      return {
        organisationId: row.organisation_id,
        campaignId: row.campaign_id,
        recipientId: Number(row.recipient_id),
      };
    }
  }
  return null;
}

export async function applyProviderEvent(db: Database, event: SesEvent): Promise<EventOutcome> {
  if (event.type === 'Other') return 'ignored';
  const found = await findRecipient(db, event.messageIds);
  // Platform email, another system's mail on the same topic, or a recipient
  // whose campaign was deleted.
  if (!found) {
    const sent = event.sentAt?.getTime();
    return sent !== undefined && Math.abs(Date.now() - sent) < RECENT_EVENT_MS
      ? 'retry'
      : 'unmatched';
  }
  const now = new Date();
  // A provider timestamp in the future is not trusted.
  const at = event.timestamp && event.timestamp <= now ? event.timestamp : now;
  const r = campaignRecipients;
  const recipient = and(eq(r.organisationId, found.organisationId), eq(r.id, found.recipientId));

  const type = event.type;
  return withTenant(
    db,
    { organisationId: found.organisationId, userId: null },
    async (tx): Promise<EventOutcome> => {
      const ctx = { organisationId: found.organisationId, actorUserId: null, ipAddress: null };
      // The campaign's figures change: the analytics rollup picks it up.
      await markCampaignChanged(tx, found.organisationId, found.campaignId);
      if (type === 'Bounce' || type === 'Complaint') {
        // Contact before recipient (see above).
        const [link] = await tx.select({ contactId: r.contactId }).from(r).where(recipient);
        if (link?.contactId) {
          await tx
            .select({ id: contacts.id })
            .from(contacts)
            .where(
              and(
                eq(contacts.organisationId, found.organisationId),
                eq(contacts.id, link.contactId),
              ),
            )
            .for('update');
        }
      }
      switch (type) {
        case 'Delivery': {
          const done = await tx
            .update(r)
            .set({ deliveredAt: at })
            .where(and(recipient, sql`${r.deliveredAt} is null`))
            .returning({ id: r.id });
          return done.length > 0 ? 'applied' : 'duplicate';
        }
        case 'Reject': {
          const done = await tx
            .update(r)
            .set({ status: 'failed', failure: 'rejected' })
            .where(and(recipient, eq(r.status, 'sent')))
            .returning({ id: r.id });
          return done.length > 0 ? 'applied' : 'duplicate';
        }
        case 'Bounce': {
          const hard = event.bounceType === 'Permanent';
          // First bounce wins, except that a hard bounce replaces a soft one.
          const [row] = await tx
            .update(r)
            .set({ bouncedAt: at, bounceType: hard ? 'hard' : 'soft' })
            .where(
              and(
                recipient,
                hard
                  ? sql`(${r.bouncedAt} is null or ${r.bounceType} = 'soft')`
                  : sql`${r.bouncedAt} is null`,
              ),
            )
            .returning({ contactId: r.contactId });
          if (!row) return 'duplicate';
          if (hard && row.contactId) {
            const changed = await tx
              .update(contacts)
              .set({ emailStatus: 'bounced', emailStatusChangedAt: now, updatedAt: now })
              .where(
                and(
                  eq(contacts.organisationId, found.organisationId),
                  eq(contacts.id, row.contactId),
                  eq(contacts.emailStatus, 'active'),
                ),
              )
              .returning({ id: contacts.id });
            if (changed.length > 0) {
              await recordContactEvents(tx, ctx, [
                {
                  contactId: row.contactId,
                  kind: 'bounced',
                  source: 'system',
                  metadata: { campaignId: found.campaignId, bounceSubType: event.bounceSubType },
                },
              ]);
            }
          }
          return 'applied';
        }
        case 'Complaint': {
          const [row] = await tx
            .update(r)
            .set({ complainedAt: at })
            .where(and(recipient, sql`${r.complainedAt} is null`))
            .returning({ contactId: r.contactId });
          if (!row) return 'duplicate';
          if (row.contactId) {
            const changed = await tx
              .update(contacts)
              .set({ emailStatus: 'suppressed', emailStatusChangedAt: now, updatedAt: now })
              .where(
                and(
                  eq(contacts.organisationId, found.organisationId),
                  eq(contacts.id, row.contactId),
                  sql`${contacts.emailStatus} <> 'suppressed'`,
                ),
              )
              .returning({ id: contacts.id });
            if (changed.length > 0) {
              await recordContactEvents(tx, ctx, [
                {
                  contactId: row.contactId,
                  kind: 'suppressed',
                  source: 'system',
                  metadata: {
                    campaignId: found.campaignId,
                    reason: 'complaint',
                    feedbackType: event.complaintFeedbackType,
                  },
                },
              ]);
            }
          }
          return 'applied';
        }
      }
    },
  );
}
