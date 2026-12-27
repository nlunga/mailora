/**
 * Provider events applied to campaign results and contacts (ADR-0010).
 *
 * - Delivery: the recipient's `delivered_at`.
 * - Bounce: `bounced_at` and the kind. A permanent (hard) bounce also marks
 *   the contact's address `bounced`, so nothing more is sent to it.
 *   Temporary (soft) bounces are counted on the contact; as many in a row as
 *   the organisation's limit also mark it `bounced` (ADR-0030). A delivery
 *   to the address it still holds starts the count again.
 * - Complaint: `complained_at`, and the address becomes `suppressed`.
 * - Reject: the provider dropped the message after accepting it (`failed`).
 * - A hard bounce or complaint whose contact was deleted, or changed its
 *   address, since the send puts the address that was mailed (the message's
 *   only destination, see `SesEvent.recipient`) on the organisation's
 *   suppression list as a hash, and marks whichever contact holds that address
 *   now; a contact that moved to another address is left alone (AUD-161).
 *
 * Each change applies once however often the provider repeats the event
 * (conditional updates), so contact history gets one entry per change.
 *
 * Locks are taken contact first, then the recipient row, the same order as
 * unsubscribing and deleting a contact, so they never deadlock each other.
 */
import { and, eq, ne, or, sql } from 'drizzle-orm';
import type { Database, Transaction } from '../db/client.js';
import {
  campaignRecipients,
  contacts,
  organisations,
  suppressedAddresses,
} from '../db/schema/index.js';
import { withTenant } from '../db/tenant.js';
import { markCampaignChanged } from '../modules/analytics/dirty.js';
import { emailHash, recordContactEvents } from '../modules/contacts/service.js';
import { NOT_ABOUT_THE_ADDRESS } from './dsn.js';
import type { SesEvent } from './sns.js';

/** `retry`: no match yet for mail sent moments ago; the caller asks SNS to send it again. */
export type EventOutcome = 'applied' | 'duplicate' | 'unmatched' | 'ignored' | 'retry';

/**
 * A send is recorded right after the provider accepts it, but an immediate
 * bounce can still race that write. Events this recent that match nothing are
 * retried (SNS redelivers after about 20 seconds) rather than dropped.
 */
export const RECENT_EVENT_MS = 2 * 60_000;

type FoundRow = { organisation_id: string; campaign_id: string; recipient_id: string | number };
const foundFrom = (row: FoundRow | undefined) =>
  row
    ? {
        organisationId: row.organisation_id,
        campaignId: row.campaign_id,
        recipientId: Number(row.recipient_id),
      }
    : null;

async function findRecipient(db: Database, messageIds: string[]) {
  for (const id of messageIds) {
    const result = await db.execute<FoundRow>(
      sql`select * from app_find_campaign_recipient(${id})`,
    );
    const found = foundFrom(result.rows[0]);
    if (found) return found;
  }
  return null;
}

/** A sent recipient by id: a bounce report's signed bounce address names it (ADR-0031). */
async function findRecipientById(db: Database, recipientId: number) {
  const result = await db.execute<FoundRow>(
    sql`select * from app_find_campaign_recipient_by_id(${recipientId})`,
  );
  return foundFrom(result.rows[0]);
}

type EventContext = { organisationId: string; actorUserId: null; ipAddress: null };

/**
 * The contact behind a send no longer holds the address that was mailed (it
 * was deleted, or its address changed) (AUD-161): suppress that address, and
 * mark any contact that holds it now (locked by the caller before the
 * recipient row).
 */
async function suppressMailedAddress(
  tx: Transaction,
  ctx: EventContext,
  address: string,
  reason: 'bounced' | 'suppressed',
  metadata: Record<string, unknown>,
) {
  const now = new Date();
  await tx
    .insert(suppressedAddresses)
    .values({ organisationId: ctx.organisationId, emailHash: emailHash(address), reason })
    .onConflictDoNothing();
  const changed = await tx
    .update(contacts)
    .set({ emailStatus: reason, emailStatusChangedAt: now, updatedAt: now })
    .where(
      and(
        eq(contacts.organisationId, ctx.organisationId),
        eq(contacts.email, address),
        reason === 'bounced'
          ? eq(contacts.emailStatus, 'active')
          : ne(contacts.emailStatus, 'suppressed'),
      ),
    )
    .returning({ id: contacts.id });
  if (changed.length > 0) {
    await recordContactEvents(
      tx,
      ctx,
      changed.map((c) => ({ contactId: c.id, kind: reason, source: 'system' as const, metadata })),
    );
  }
}

/**
 * Soft bounces that say something about the address (AUD-520). A refusal of
 * the message itself (its content, an attachment, its size) does not: a
 * template that trips one company's filter must not mark all its people
 * bounced. SES's subtypes; other values (a mailbox's DSN) count.
 */
const MESSAGE_REFUSALS = new Set([
  'ContentRejected',
  'AttachmentRejected',
  'MessageTooLarge',
  // A bounce report's sender, routing or protocol trouble (ADR-0031, AUD-531).
  NOT_ABOUT_THE_ADDRESS,
]);
export const countsAsSoftBounce = (subType: string | null) =>
  !subType || !MESSAGE_REFUSALS.has(subType);

/**
 * One more soft bounce for a contact (locked by the caller); at the
 * organisation's limit its address becomes `bounced` (ADR-0030).
 */
/**
 * A message sent to the contact after its last counted soft bounce, and
 * before this one, that drew no bounce report within this long is taken as
 * delivered: providers without delivery events (an SMTP relay, ADR-0031) would
 * otherwise never start the count again (AUD-530).
 */
const PRESUMED_DELIVERED_AFTER = '3 days';

async function countSoftBounce(
  tx: Transaction,
  ctx: EventContext,
  contactId: string,
  /** When the soft-bounced message was sent. */
  sentAt: Date | null,
  metadata: Record<string, unknown>,
) {
  const [org] = await tx
    .select({ limit: organisations.softBounceLimit })
    .from(organisations)
    .where(eq(organisations.id, ctx.organisationId));
  const r = campaignRecipients;
  const sentBetween = sentAt
    ? sql`exists (
        select 1 from ${r}
        where ${r.organisationId} = ${ctx.organisationId}
          and ${r.contactId} = ${contactId}
          and ${r.status} = 'sent'
          and ${r.bouncedAt} is null
          and ${r.sentAt} < ${sentAt}
          and ${r.sentAt} > coalesce(${contacts.softBounceSentAt}, '-infinity'::timestamptz)
          and ${r.sentAt} < now() - ${PRESUMED_DELIVERED_AFTER}::interval
      )`
    : sql`false`;
  const [counted] = await tx
    .update(contacts)
    .set({
      softBounces: sql`case when ${sentBetween} then 1 else least(${contacts.softBounces} + 1, 100) end`,
      ...(sentAt
        ? {
            softBounceSentAt: sql`greatest(coalesce(${contacts.softBounceSentAt}, ${sentAt}), ${sentAt})`,
          }
        : {}),
    })
    .where(and(eq(contacts.organisationId, ctx.organisationId), eq(contacts.id, contactId)))
    .returning({ softBounces: contacts.softBounces });
  const limit = org?.limit ?? null;
  if (!counted || limit === null || counted.softBounces < limit) return;
  const now = new Date();
  const changed = await tx
    .update(contacts)
    .set({ emailStatus: 'bounced', emailStatusChangedAt: now, updatedAt: now })
    .where(
      and(
        eq(contacts.organisationId, ctx.organisationId),
        eq(contacts.id, contactId),
        eq(contacts.emailStatus, 'active'),
      ),
    )
    .returning({ id: contacts.id });
  if (changed.length > 0) {
    await recordContactEvents(tx, ctx, [
      {
        contactId,
        kind: 'bounced',
        source: 'system',
        metadata: { ...metadata, softBounces: counted.softBounces, limit },
      },
    ]);
  }
}

export async function applyProviderEvent(
  db: Database,
  event: SesEvent,
  /** The recipient row, when the event names it itself (a verified bounce address). */
  recipientId?: number,
): Promise<EventOutcome> {
  if (event.type === 'Other') return 'ignored';
  const found =
    recipientId === undefined
      ? await findRecipient(db, event.messageIds)
      : await findRecipientById(db, recipientId);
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
      const ctx: EventContext = {
        organisationId: found.organisationId,
        actorUserId: null,
        ipAddress: null,
      };
      // The campaign's figures change: the analytics rollup picks it up.
      await markCampaignChanged(tx, found.organisationId, found.campaignId);
      // The address the linked contact holds now (read under its lock).
      let heldAddress: string | null = null;
      if (type === 'Bounce' || type === 'Complaint') {
        // Contact before recipient (see above): the linked contact and any
        // contact holding the mailed address, in one statement in id order, so
        // a deletion committing in between still leaves the latter locked.
        const [link] = await tx.select({ contactId: r.contactId }).from(r).where(recipient);
        const which = [
          link?.contactId ? eq(contacts.id, link.contactId) : undefined,
          event.recipient ? eq(contacts.email, event.recipient) : undefined,
        ].filter((c) => c !== undefined);
        if (link && which.length > 0) {
          const locked = await tx
            .select({ id: contacts.id, email: contacts.email })
            .from(contacts)
            .where(and(eq(contacts.organisationId, found.organisationId), or(...which)))
            .orderBy(contacts.id)
            .for('update');
          heldAddress = locked.find((c) => c.id === link.contactId)?.email ?? null;
        }
      }
      /** Whether the mailed address must be handled apart from the linked contact. */
      const elsewhere = (
        contactId: string | null,
      ): 'contact deleted' | 'address changed' | null => {
        if (!event.recipient) return null;
        if (!contactId) return 'contact deleted';
        return heldAddress !== null && heldAddress !== event.recipient ? 'address changed' : null;
      };
      switch (type) {
        case 'Delivery': {
          // Contact before recipient (see above). Only a contact that still
          // holds the mailed address starts its soft-bounce count again, and
          // only on the first report of this delivery: a late or repeated one
          // for an older message must not undo newer soft bounces (AUD-523).
          const [link] = await tx
            .select({ contactId: r.contactId, deliveredAt: r.deliveredAt })
            .from(r)
            .where(recipient);
          if (link?.contactId && !link.deliveredAt && event.recipient) {
            await tx
              .update(contacts)
              .set({ softBounces: 0 })
              .where(
                and(
                  eq(contacts.organisationId, found.organisationId),
                  eq(contacts.id, link.contactId),
                  eq(contacts.email, event.recipient),
                  sql`${contacts.softBounces} > 0`,
                ),
              );
          }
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
            .returning({ contactId: r.contactId, sentAt: r.sentAt });
          if (!row) return 'duplicate';
          const afterSend = hard ? elsewhere(row.contactId) : null;
          if (afterSend && event.recipient) {
            await suppressMailedAddress(tx, ctx, event.recipient, 'bounced', {
              campaignId: found.campaignId,
              bounceSubType: event.bounceSubType,
              afterSend,
            });
          } else if (
            !hard &&
            row.contactId &&
            event.recipient &&
            !elsewhere(row.contactId) &&
            countsAsSoftBounce(event.bounceSubType)
          ) {
            await countSoftBounce(tx, ctx, row.contactId, row.sentAt, {
              campaignId: found.campaignId,
              bounceSubType: event.bounceSubType,
            });
          } else if (hard && row.contactId) {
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
          const afterSend = elsewhere(row.contactId);
          if (afterSend && event.recipient) {
            await suppressMailedAddress(tx, ctx, event.recipient, 'suppressed', {
              campaignId: found.campaignId,
              reason: 'complaint',
              feedbackType: event.complaintFeedbackType,
              afterSend,
            });
          } else if (row.contactId) {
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
