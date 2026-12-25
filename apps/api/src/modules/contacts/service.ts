import { createHash } from 'node:crypto';
import { and, eq, inArray, isNotNull, ne, or, sql } from 'drizzle-orm';
import type { ConsentSource, ContactEventKind, CustomFieldType } from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import {
  audienceMemberships,
  audiences,
  contactEvents,
  contactTags,
  contacts,
  customFields,
  suppressedAddresses,
  tags,
} from '../../db/schema/index.js';
import { AppError } from '../../lib/errors.js';
import { enrolFromEvents } from '../automations/enrol.js';
import { emitContactWebhooks } from '../webhooks/emit.js';

export interface EventInput {
  contactId: string;
  kind: ContactEventKind;
  audienceId?: string | null;
  source: ConsentSource;
  metadata?: Record<string, unknown>;
  /**
   * What automations need to know (ADR-0013), not stored: the tags added, and
   * the fields changed (`first_name`, `last_name` or a custom field id), and
   * the form submitted (ADR-0014).
   */
  trigger?: { tagIdsAdded?: string[]; fields?: string[]; formId?: string };
}

export interface EventContext {
  organisationId: string;
  actorUserId: string | null;
  ipAddress: string | null;
}

/**
 * Append contact history rows (consent and changes) in the caller's
 * transaction, and start any automations the changes trigger (ADR-0013).
 */
export async function recordContactEvents(
  tx: Transaction,
  ctx: EventContext,
  events: EventInput[],
): Promise<void> {
  if (events.length === 0) return;
  // Keep the audience's name with the event, so history stays readable after
  // the audience is deleted (AUD-053).
  const audienceIds = [...new Set(events.flatMap((e) => (e.audienceId ? [e.audienceId] : [])))];
  const names = new Map(
    audienceIds.length === 0
      ? []
      : (
          await tx
            .select({ id: audiences.id, name: audiences.name })
            .from(audiences)
            .where(
              and(
                eq(audiences.organisationId, ctx.organisationId),
                inArray(audiences.id, audienceIds),
              ),
            )
        ).map((a) => [a.id, a.name]),
  );
  await tx.insert(contactEvents).values(
    events.map((e) => ({
      organisationId: ctx.organisationId,
      contactId: e.contactId,
      kind: e.kind,
      audienceId: e.audienceId ?? null,
      source: e.source,
      actorUserId: ctx.actorUserId,
      metadata: {
        ...e.metadata,
        ...(e.audienceId && names.has(e.audienceId)
          ? { audienceName: names.get(e.audienceId) }
          : {}),
      },
      ipAddress: ctx.ipAddress,
    })),
  );
  await enrolFromEvents(tx, ctx.organisationId, events);
  await emitContactWebhooks(tx, ctx.organisationId, events);
}

/**
 * Resolve ids that must belong to the organisation. Unknown ids (including
 * another organisation's, which RLS hides) give one 400 with a field error, not
 * a foreign-key failure.
 */
export async function requireOwned(
  tx: Transaction,
  organisationId: string,
  kind: 'audience' | 'tag',
  ids: string[],
  field: string,
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const table = kind === 'audience' ? audiences : tags;
  const rows = await tx
    .select({ id: table.id, name: table.name })
    .from(table)
    .where(and(eq(table.organisationId, organisationId), inArray(table.id, ids)));
  if (rows.length !== new Set(ids).size) {
    const message = kind === 'audience' ? 'Choose an existing audience' : 'Choose an existing tag';
    throw new AppError(400, 'VALIDATION_FAILED', message, { [field]: [message] });
  }
  return new Map(rows.map((r) => [r.id, r.name]));
}

// No year 0000: PostgreSQL has no year 0, and date values are compared as dates.
const DATE = /^(?!0000)\d{4}-\d{2}-\d{2}$/;

function validValue(type: CustomFieldType, value: unknown): boolean {
  switch (type) {
    case 'text':
      return typeof value === 'string' && value.length <= 500;
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'date': {
      if (typeof value !== 'string' || !DATE.test(value)) return false;
      const d = new Date(`${value}T00:00:00Z`);
      return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(value);
    }
  }
}

/**
 * Check custom field values against the organisation's field definitions and
 * merge them into `existing`. `null` clears a value; blank text clears it too.
 * Values for deleted fields are dropped.
 */
export async function mergeAttributes(
  tx: Transaction,
  organisationId: string,
  existing: Record<string, unknown>,
  input: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const fields = await tx
    .select({ id: customFields.id, type: customFields.type, label: customFields.label })
    .from(customFields)
    .where(eq(customFields.organisationId, organisationId));
  const byId = new Map(fields.map((f) => [f.id, f]));
  const errors: Record<string, string[]> = {};
  const merged: Record<string, unknown> = {};
  for (const [id, value] of Object.entries(existing)) if (byId.has(id)) merged[id] = value;

  for (const [id, raw] of Object.entries(input)) {
    const field = byId.get(id);
    if (!field) {
      errors[`attributes.${id}`] = ['This field no longer exists'];
      continue;
    }
    const value = typeof raw === 'string' ? raw.trim() : raw;
    if (value === null || value === '') {
      delete merged[id];
    } else if (validValue(field.type, value)) {
      merged[id] = value;
    } else {
      errors[`attributes.${id}`] = [`Enter a valid ${field.type} for ${field.label}`];
    }
  }
  if (Object.keys(errors).length > 0) {
    throw new AppError(400, 'VALIDATION_FAILED', 'Some fields need attention.', errors);
  }
  return merged;
}

export const resubscribeRefused = () =>
  new AppError(
    409,
    'RESUBSCRIBE_NOT_ALLOWED',
    'This person unsubscribed from this audience. You can only add them back as pending, so they must confirm again.',
  );

export const consentRequired = () =>
  new AppError(400, 'VALIDATION_FAILED', 'Confirm you have permission to email this person.', {
    consentAttested: ['Confirm you have permission to email this person'],
  });

export const unsubscribeRecordKept = () =>
  new AppError(
    409,
    'UNSUBSCRIBE_RECORD_KEPT',
    'This person unsubscribed from this audience. The record is kept so they are never emailed from it again.',
  );

export const addressOnSuppressionList = () =>
  new AppError(
    409,
    'ADDRESS_ON_SUPPRESSION_LIST',
    'This address is on your suppression list because it unsubscribed, bounced or was suppressed before. Only the person can lift this, by subscribing again themselves.',
  );

/** SHA-256 of a normalised address: the suppression list never stores the address itself. */
export function emailHash(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase(), 'utf8').digest('hex');
}

export async function isOnSuppressionList(
  tx: Transaction,
  organisationId: string,
  email: string,
): Promise<boolean> {
  const [row] = await tx
    .select({ hash: suppressedAddresses.emailHash })
    .from(suppressedAddresses)
    .where(
      and(
        eq(suppressedAddresses.organisationId, organisationId),
        eq(suppressedAddresses.emailHash, emailHash(email)),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/**
 * Before contacts are deleted, add every address that must stay unreachable
 * (suppressed, bounced, or unsubscribed from any audience) to the
 * organisation's suppression list, so deleting and re-adding a contact can
 * never undo an unsubscribe.
 */
export async function preserveSuppressions(
  tx: Transaction,
  organisationId: string,
  contactIds: string[],
): Promise<void> {
  if (contactIds.length === 0) return;
  const rows = await tx
    .selectDistinct({ email: contacts.email, emailStatus: contacts.emailStatus })
    .from(contacts)
    .leftJoin(
      audienceMemberships,
      and(
        eq(audienceMemberships.organisationId, contacts.organisationId),
        eq(audienceMemberships.contactId, contacts.id),
        isNotNull(audienceMemberships.unsubscribedAt),
      ),
    )
    .where(
      and(
        eq(contacts.organisationId, organisationId),
        inArray(contacts.id, contactIds),
        or(ne(contacts.emailStatus, 'active'), isNotNull(audienceMemberships.contactId)),
      ),
    );
  if (rows.length === 0) return;
  await tx
    .insert(suppressedAddresses)
    .values(
      rows.map((r) => ({
        organisationId,
        emailHash: emailHash(r.email),
        reason: r.emailStatus === 'active' ? ('unsubscribed' as const) : r.emailStatus,
      })),
    )
    .onConflictDoNothing();
}

/** Serialise count-then-insert limit checks per organisation and kind (AUD-052). */
export async function lockForLimit(tx: Transaction, organisationId: string, kind: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`limit:${kind}:${organisationId}`}))`,
  );
}

/** Tags of each contact, sorted by name. */
export async function tagsFor(tx: Transaction, organisationId: string, ids: string[]) {
  const map = new Map<string, Array<{ id: string; name: string }>>();
  if (ids.length === 0) return map;
  const rows = await tx
    .select({ contactId: contactTags.contactId, id: tags.id, name: tags.name })
    .from(contactTags)
    .innerJoin(
      tags,
      and(eq(tags.organisationId, contactTags.organisationId), eq(tags.id, contactTags.tagId)),
    )
    .where(and(eq(contactTags.organisationId, organisationId), inArray(contactTags.contactId, ids)))
    .orderBy(sql`lower(${tags.name})`);
  for (const r of rows) {
    const list = map.get(r.contactId) ?? [];
    list.push({ id: r.id, name: r.name });
    map.set(r.contactId, list);
  }
  return map;
}
