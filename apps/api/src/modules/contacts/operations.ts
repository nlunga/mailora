/**
 * Contact changes shared by the web app's routes and API v1 (ADR-0015), so
 * both follow the same rules: consent on subscribe, no resubscribing someone
 * who unsubscribed (AUD-045), suppression kept across re-creation and erasure
 * (AUD-046), and history events with their source.
 */
import { and, eq, inArray } from 'drizzle-orm';
import { planLimitError, reserveContacts } from '../billing/entitlements.js';
import type { SubscriptionStatus } from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import { audienceMemberships, contacts, contactTags, tags } from '../../db/schema/index.js';
import { recordAudit } from '../../lib/audit.js';
import { AppError, isUniqueViolation, notFound } from '../../lib/errors.js';
import { emitWebhookEvents, eraseContactWebhookData } from '../webhooks/emit.js';
import { loadApiContacts } from './public-shape.js';
import {
  isOnSuppressionList,
  mergeAttributes,
  preserveSuppressions,
  recordContactEvents,
  requireOwned,
  resubscribeRefused,
  unsubscribeRecordKept,
  type EventContext,
} from './service.js';

/** Who made a change: a team member in the app, or an API key. */
export type ChangeSource = 'manual' | 'api';

export const contactNotFound = () => notFound('Contact not found.');

export function duplicateContact(err: unknown): never {
  if (isUniqueViolation(err, 'contacts_org_email_key')) {
    throw new AppError(409, 'CONTACT_EXISTS', 'A contact with this email already exists.', {
      email: ['A contact with this email already exists'],
    });
  }
  throw err;
}

/** The contact row, locked for this transaction, or 404. */
export async function lockContact(tx: Transaction, organisationId: string, id: string) {
  const [row] = await tx
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, id), eq(contacts.organisationId, organisationId)))
    .limit(1)
    .for('update');
  if (!row) throw contactNotFound();
  return row;
}

/** The fields a change touched, as automation triggers name them (ADR-0013). */
export function triggerFields(
  current: {
    firstName: string | null;
    lastName: string | null;
    attributes: Record<string, unknown>;
  },
  changes: {
    firstName?: string | null;
    lastName?: string | null;
    attributes?: Record<string, unknown>;
  },
): string[] {
  const fields: string[] = [];
  if (changes.firstName !== undefined && changes.firstName !== current.firstName) {
    fields.push('first_name');
  }
  if (changes.lastName !== undefined && changes.lastName !== current.lastName) {
    fields.push('last_name');
  }
  if (changes.attributes) {
    const ids = new Set([...Object.keys(current.attributes), ...Object.keys(changes.attributes)]);
    for (const id of ids) {
      if (JSON.stringify(current.attributes[id]) !== JSON.stringify(changes.attributes[id])) {
        fields.push(id);
      }
    }
  }
  return fields;
}

const CONSENT_BY_SOURCE: Record<ChangeSource, string> = {
  manual: 'attested_by_team_member',
  api: 'attested_by_api_client',
};

/**
 * Set a contact's status in an audience, enforcing the consent rules, and
 * record the change. Returns false when nothing changed. Callers check that
 * consent was attested before subscribing.
 */
export async function setSubscription(
  tx: Transaction,
  ctx: EventContext,
  contactId: string,
  audienceId: string,
  status: SubscriptionStatus,
  source: ChangeSource,
): Promise<boolean> {
  const [current] = await tx
    .select({
      status: audienceMemberships.status,
      unsubscribedAt: audienceMemberships.unsubscribedAt,
    })
    .from(audienceMemberships)
    .where(
      and(
        eq(audienceMemberships.organisationId, ctx.organisationId),
        eq(audienceMemberships.audienceId, audienceId),
        eq(audienceMemberships.contactId, contactId),
      ),
    )
    .for('update');
  if (current?.status === status) return false;
  if (status === 'subscribed' && current?.unsubscribedAt) throw resubscribeRefused();

  const now = new Date();
  const stamps = {
    status,
    source,
    statusChangedAt: now,
    ...(status === 'subscribed' ? { subscribedAt: now } : {}),
    ...(status === 'unsubscribed' ? { unsubscribedAt: now } : {}),
  };
  await tx
    .insert(audienceMemberships)
    .values({ organisationId: ctx.organisationId, audienceId, contactId, ...stamps })
    .onConflictDoUpdate({
      target: [audienceMemberships.audienceId, audienceMemberships.contactId],
      set: stamps,
    });
  await recordContactEvents(tx, ctx, [
    {
      contactId,
      kind: status,
      audienceId,
      source,
      metadata: {
        ...(current ? { from: current.status } : {}),
        ...(status === 'subscribed' ? { consent: CONSENT_BY_SOURCE[source] } : {}),
      },
    },
  ]);
  return true;
}

export interface NewContact {
  email: string;
  firstName: string | null;
  lastName: string | null;
  /** Custom field values keyed by field id. */
  attributes: Record<string, unknown>;
  tagIds: string[];
  subscriptions: Array<{ audienceId: string; status: 'subscribed' | 'pending' }>;
}

/**
 * Create a contact with its tags and subscriptions. The caller has checked
 * consent for any `subscribed` entry. 409 CONTACT_EXISTS for a known email.
 */
export async function createContact(
  tx: Transaction,
  ctx: EventContext,
  input: NewContact,
  source: ChangeSource,
): Promise<string> {
  const { organisationId } = ctx;
  await requireOwned(
    tx,
    organisationId,
    'audience',
    input.subscriptions.map((s) => s.audienceId),
    'subscriptions',
  );
  await requireOwned(tx, organisationId, 'tag', input.tagIds, 'tagIds');
  const attributes = await mergeAttributes(tx, organisationId, {}, input.attributes);
  // An address that unsubscribed, bounced or was suppressed before it was
  // deleted comes back suppressed (AUD-046).
  const listed = await isOnSuppressionList(tx, organisationId, input.email);
  // The plan's contact limit (ADR-0016), checked last so a bad request still
  // gets its own error.
  const room = await reserveContacts(tx, organisationId, 1);
  if (room.allowed < 1) throw planLimitError('contacts', room.limit ?? 0, room.plan);
  const [row] = await tx
    .transaction((sp) =>
      sp
        .insert(contacts)
        .values({
          organisationId,
          email: input.email,
          firstName: input.firstName,
          lastName: input.lastName,
          attributes,
          ...(listed
            ? { emailStatus: 'suppressed' as const, emailStatusChangedAt: new Date() }
            : {}),
        })
        .returning({ id: contacts.id }),
    )
    .catch(duplicateContact);
  const contactId = row!.id;
  if (input.tagIds.length > 0) {
    await tx
      .insert(contactTags)
      .values(input.tagIds.map((tagId) => ({ organisationId, contactId, tagId })));
  }
  await recordContactEvents(tx, ctx, [
    { contactId, kind: 'created', source },
    ...(listed
      ? [
          {
            contactId,
            kind: 'suppressed' as const,
            source: 'system' as const,
            metadata: { reason: 'On your suppression list' },
          },
        ]
      : []),
  ]);
  const seen = new Set<string>();
  for (const s of input.subscriptions) {
    if (seen.has(s.audienceId)) continue;
    seen.add(s.audienceId);
    await setSubscription(tx, ctx, contactId, s.audienceId, s.status, source);
  }
  return contactId;
}

export interface ContactChanges {
  email?: string;
  firstName?: string | null;
  lastName?: string | null;
  /** Custom field values keyed by field id, merged into the current ones. */
  attributes?: Record<string, unknown>;
}

/** Change a contact's details. Returns the names of the fields that changed. */
export async function updateContact(
  tx: Transaction,
  ctx: EventContext,
  id: string,
  input: ContactChanges,
  source: ChangeSource,
): Promise<string[]> {
  const { organisationId } = ctx;
  const current = await lockContact(tx, organisationId, id);
  const changes: Partial<typeof contacts.$inferInsert> = {};
  const changed: string[] = [];
  if (input.email !== undefined && input.email !== current.email) {
    changes.email = input.email;
    changed.push('email');
  }
  if (input.firstName !== undefined && input.firstName !== current.firstName) {
    changes.firstName = input.firstName;
    changed.push('firstName');
  }
  if (input.lastName !== undefined && input.lastName !== current.lastName) {
    changes.lastName = input.lastName;
    changed.push('lastName');
  }
  if (input.attributes) {
    const merged = await mergeAttributes(tx, organisationId, current.attributes, input.attributes);
    if (JSON.stringify(merged) !== JSON.stringify(current.attributes)) {
      changes.attributes = merged;
      changed.push('attributes');
    }
  }
  if (changed.length === 0) return [];
  // The old address keeps any unsubscribe, bounce or complaint: list it
  // before it is replaced, as a deletion does, so it cannot be re-created as
  // a fresh subscriber (AUD-238).
  if (changes.email !== undefined) await preserveSuppressions(tx, organisationId, [id]);
  // Soft bounces belonged to the old address (ADR-0030).
  if (changes.email !== undefined) changes.softBounces = 0;
  const nowListed =
    changes.email !== undefined &&
    current.emailStatus === 'active' &&
    (await isOnSuppressionList(tx, organisationId, changes.email));
  if (nowListed) {
    changes.emailStatus = 'suppressed';
    changes.emailStatusChangedAt = new Date();
  }
  await tx
    .transaction((sp) =>
      sp
        .update(contacts)
        .set({ ...changes, updatedAt: new Date() })
        .where(and(eq(contacts.id, id), eq(contacts.organisationId, organisationId))),
    )
    .catch(duplicateContact);
  // History records which fields changed, not their values.
  await recordContactEvents(tx, ctx, [
    {
      contactId: id,
      kind: 'updated',
      source,
      metadata: { fields: changed },
      trigger: { fields: triggerFields(current, changes) },
    },
    ...(nowListed
      ? [
          {
            contactId: id,
            kind: 'suppressed' as const,
            source: 'system' as const,
            metadata: { reason: 'On your suppression list' },
          },
        ]
      : []),
  ]);
  return changed;
}

/**
 * Erase a contact: memberships, tags and history go with it, but an
 * unsubscribe or suppression survives as a hashed suppression entry (AUD-046).
 */
export async function deleteContact(
  tx: Transaction,
  ctx: EventContext,
  id: string,
  audit: { metadata?: Record<string, unknown> } = {},
): Promise<void> {
  const { organisationId } = ctx;
  // The webhook carries what the contact was, read before it goes.
  const before = (await loadApiContacts(tx, organisationId, [id])).get(id);
  await preserveSuppressions(tx, organisationId, [id]);
  const [row] = await tx
    .delete(contacts)
    .where(and(eq(contacts.id, id), eq(contacts.organisationId, organisationId)))
    .returning({ id: contacts.id });
  if (!row) throw contactNotFound();
  await eraseContactWebhookData(tx, organisationId, [id]);
  await recordAudit(tx, {
    organisationId,
    actorUserId: ctx.actorUserId,
    action: 'contact.deleted',
    targetType: 'contact',
    targetId: id,
    ...(audit.metadata ? { metadata: audit.metadata } : {}),
    ipAddress: ctx.ipAddress,
  });
  if (before) {
    await emitWebhookEvents(tx, organisationId, [
      { type: 'contact.deleted', data: { contact: { id: before.id, email: before.email } } },
    ]);
  }
}

/** Take a contact out of an audience. Someone who unsubscribed stays on record (AUD-045). */
export async function removeFromAudience(
  tx: Transaction,
  ctx: EventContext,
  id: string,
  audienceId: string,
  source: ChangeSource,
): Promise<void> {
  const { organisationId } = ctx;
  await lockContact(tx, organisationId, id);
  const where = and(
    eq(audienceMemberships.organisationId, organisationId),
    eq(audienceMemberships.audienceId, audienceId),
    eq(audienceMemberships.contactId, id),
  );
  const [existing] = await tx
    .select({ unsubscribedAt: audienceMemberships.unsubscribedAt })
    .from(audienceMemberships)
    .where(where)
    .for('update');
  if (!existing) throw notFound('This contact is not in that audience.');
  // The unsubscribe record is what keeps them from being emailed again (AUD-045).
  if (existing.unsubscribedAt) throw unsubscribeRecordKept();
  const [row] = await tx
    .delete(audienceMemberships)
    .where(where)
    .returning({ status: audienceMemberships.status });
  if (!row) throw notFound('This contact is not in that audience.');
  await recordContactEvents(tx, ctx, [
    {
      contactId: id,
      kind: 'removed_from_audience',
      audienceId,
      source,
      metadata: { from: row.status },
    },
  ]);
}

/**
 * Change a contact's tags: `set` replaces them all; otherwise `add` and
 * `remove` apply to the current ones. Returns whether anything changed.
 */
export async function changeContactTags(
  tx: Transaction,
  ctx: EventContext,
  id: string,
  change: { set: string[] } | { add: string[]; remove: string[] },
  source: ChangeSource,
): Promise<boolean> {
  const { organisationId } = ctx;
  await lockContact(tx, organisationId, id);
  const named = 'set' in change ? change.set : [...change.add, ...change.remove];
  const names = await requireOwned(tx, organisationId, 'tag', named, 'tagIds');
  const current = await tx
    .select({ tagId: contactTags.tagId, name: tags.name })
    .from(contactTags)
    .innerJoin(
      tags,
      and(eq(tags.organisationId, contactTags.organisationId), eq(tags.id, contactTags.tagId)),
    )
    .where(and(eq(contactTags.organisationId, organisationId), eq(contactTags.contactId, id)));
  const currentIds = new Set(current.map((c) => c.tagId));
  const target =
    'set' in change
      ? new Set(change.set)
      : new Set([...currentIds, ...change.add].filter((t) => !change.remove.includes(t)));
  const added = [...target].filter((t) => !currentIds.has(t));
  const removed = current.filter((c) => !target.has(c.tagId));
  if (added.length === 0 && removed.length === 0) return false;
  if (removed.length > 0) {
    await tx.delete(contactTags).where(
      and(
        eq(contactTags.organisationId, organisationId),
        eq(contactTags.contactId, id),
        inArray(
          contactTags.tagId,
          removed.map((r) => r.tagId),
        ),
      ),
    );
  }
  if (added.length > 0) {
    await tx
      .insert(contactTags)
      .values(added.map((tagId) => ({ organisationId, contactId: id, tagId })));
  }
  await recordContactEvents(tx, ctx, [
    {
      contactId: id,
      kind: 'tags_changed',
      source,
      metadata: { added: added.map((t) => names.get(t)), removed: removed.map((r) => r.name) },
      trigger: { tagIdsAdded: added },
    },
  ]);
  return true;
}
