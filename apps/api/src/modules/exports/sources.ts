/**
 * CSV files read in pages (slice B, ADR-0025). Each source loads its first
 * page before returning, so a refusal (a permission, a foreign audience, a
 * deleted campaign) is an ordinary error rather than a broken file. Every
 * page runs in its own short transaction through `scoped`, which re-checks
 * the person's membership and permission, so memory stays flat and a removal
 * mid-file stops it.
 *
 * The direct downloads (`/api/contacts/export.csv`,
 * `/api/campaigns/:id/activity.csv`) and the background exports share these.
 */
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import {
  csvLine,
  type AuditFilters,
  type ContactExportFilters,
  type SubscriptionStatus,
} from '@mailora/shared';
import {
  audienceMemberships,
  contacts,
  contactTags,
  customFields,
  tags,
} from '../../db/schema/index.js';
import { notFound } from '../../lib/errors.js';
import type { OrganisationScope } from '../../lib/organisation-scope.js';
import { auditEntries } from '../audit/routes.js';
import { contactFilterConditions } from '../contacts/filters.js';
import { requireOwned } from '../contacts/service.js';
import {
  savedDefinition,
  segmentTimeoutError,
  segmentWhere,
  setSegmentTimeout,
} from '../segments/service.js';

/** Runs one page in a fresh transaction for the person, after checking they still may. */
export type Scoped = <T>(fn: (scope: OrganisationScope) => Promise<T>) => Promise<T>;

/** Rows read per transaction. */
export const EXPORT_PAGE_SIZE = 1_000;

/** The lines of a CSV file, the first (with a BOM for Excel) being the header. */
export type CsvLines = AsyncGenerator<string, void, undefined>;

const iso = (d: Date | null) => (d ? new Date(d).toISOString() : '');

/**
 * Contacts matching the list's filters, newest first. Not a point-in-time
 * snapshot: contacts changed mid-file may appear in their old or new form.
 * `onStart` runs in the first page's transaction (to record the export).
 */
export async function contactsCsv(
  scoped: Scoped,
  query: ContactExportFilters,
  onStart?: (scope: OrganisationScope) => Promise<void>,
): Promise<CsvLines> {
  let first = true;
  const page = (cursor: { createdAt: string; id: string } | null) =>
    scoped(async (scope) => {
      const { tx, organisationId } = scope;
      const fields = await tx
        .select({ id: customFields.id, key: customFields.key })
        .from(customFields)
        .where(eq(customFields.organisationId, organisationId))
        .orderBy(asc(customFields.createdAt), asc(customFields.id));
      if (first) {
        if (query.audienceId) {
          await requireOwned(tx, organisationId, 'audience', [query.audienceId], 'audienceId');
        }
        await onStart?.(scope);
      }
      const where = contactFilterConditions(organisationId, query);
      if (query.segmentId) {
        // Re-evaluated per page: refuses to continue if the segment now
        // names something deleted, rather than widening mid-file.
        const definition = await savedDefinition(tx, organisationId, query.segmentId);
        where.push(await segmentWhere(tx, organisationId, definition));
        await setSegmentTimeout(tx);
      }
      if (cursor) {
        where.push(
          sql`(${contacts.createdAt}, ${contacts.id}) < (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)`,
        );
      }
      const rows = await tx
        .select({
          id: contacts.id,
          email: contacts.email,
          firstName: contacts.firstName,
          lastName: contacts.lastName,
          emailStatus: contacts.emailStatus,
          attributes: contacts.attributes,
          createdAt: contacts.createdAt,
          sortKey: sql<string>`${contacts.createdAt}::text`,
        })
        .from(contacts)
        .where(and(...where))
        .orderBy(desc(contacts.createdAt), desc(contacts.id))
        .limit(EXPORT_PAGE_SIZE)
        .catch((err: unknown) => {
          throw segmentTimeoutError(err) ?? err;
        });
      const ids = rows.map((r) => r.id);
      const tagNames = new Map<string, string[]>();
      const statuses = new Map<string, SubscriptionStatus>();
      if (ids.length > 0) {
        const tagRows = await tx
          .select({ contactId: contactTags.contactId, name: tags.name })
          .from(contactTags)
          .innerJoin(
            tags,
            and(
              eq(tags.organisationId, contactTags.organisationId),
              eq(tags.id, contactTags.tagId),
            ),
          )
          .where(
            and(
              eq(contactTags.organisationId, organisationId),
              inArray(contactTags.contactId, ids),
            ),
          )
          .orderBy(sql`lower(${tags.name})`);
        for (const t of tagRows) {
          tagNames.set(t.contactId, [...(tagNames.get(t.contactId) ?? []), t.name]);
        }
        if (query.audienceId) {
          const memberships = await tx
            .select({
              contactId: audienceMemberships.contactId,
              status: audienceMemberships.status,
            })
            .from(audienceMemberships)
            .where(
              and(
                eq(audienceMemberships.organisationId, organisationId),
                eq(audienceMemberships.audienceId, query.audienceId),
                inArray(audienceMemberships.contactId, ids),
              ),
            );
          for (const m of memberships) statuses.set(m.contactId, m.status);
        }
      }
      first = false;
      return { fields, rows, tagNames, statuses };
    });

  const initial = await page(null);
  const fields = initial.fields;
  const header = [
    'email',
    'first_name',
    'last_name',
    'email_status',
    ...(query.audienceId ? ['audience_status'] : []),
    'tags',
    'created_at',
    ...fields.map((f) => f.key),
  ];
  const toLine = (p: typeof initial, r: (typeof initial.rows)[number]) =>
    csvLine([
      r.email,
      r.firstName,
      r.lastName,
      r.emailStatus,
      ...(query.audienceId ? [p.statuses.get(r.id) ?? ''] : []),
      (p.tagNames.get(r.id) ?? []).join('; '),
      r.createdAt.toISOString(),
      // Columns follow the field list read with the first page.
      ...fields.map((f) => {
        const v = r.attributes[f.id];
        return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? v : '';
      }),
    ]);

  return (async function* lines() {
    // BOM: lets Excel open the UTF-8 file with accents intact.
    yield `\uFEFF${csvLine(header)}`;
    let current = initial;
    for (;;) {
      for (const r of current.rows) yield toLine(current, r);
      const last = current.rows[current.rows.length - 1];
      if (!last || current.rows.length < EXPORT_PAGE_SIZE) return;
      current = await page({ createdAt: last.sortKey, id: last.id });
    }
  })();
}

/** Each recipient of a campaign and what they did, in the order they were added. */
export async function campaignActivityCsv(
  scoped: Scoped,
  campaignId: string,
  onStart?: (scope: OrganisationScope) => Promise<void>,
): Promise<CsvLines> {
  type Row = {
    id: number;
    email: string | null;
    status: string;
    failure: string | null;
    sent_at: Date | null;
    delivered_at: Date | null;
    bounced_at: Date | null;
    bounce_type: string | null;
    complained_at: Date | null;
    unsubscribed_at: Date | null;
    opened_at: Date | null;
    human_opened_at: Date | null;
    open_count: number;
    clicked_at: Date | null;
    human_clicked_at: Date | null;
    click_count: number;
  };
  let first = true;
  const page = (after: number) =>
    scoped(async (scope) => {
      const { tx, organisationId } = scope;
      if (first) {
        const [c] = (
          await tx.execute<{ id: string }>(
            sql`select id from campaigns where organisation_id = ${organisationId} and id = ${campaignId}`,
          )
        ).rows;
        if (!c) throw notFound('Campaign not found.');
        await onStart?.(scope);
        first = false;
      }
      return (
        await tx.execute<Row>(sql`
          select r.id, c.email, r.status, r.failure, r.sent_at, r.delivered_at, r.bounced_at,
            r.bounce_type, r.complained_at, r.unsubscribed_at, r.opened_at, r.human_opened_at,
            r.open_count, r.clicked_at, r.human_clicked_at, r.click_count
          from campaign_recipients r
          left join contacts c on c.organisation_id = r.organisation_id and c.id = r.contact_id
          where r.organisation_id = ${organisationId} and r.campaign_id = ${campaignId}
            and r.id > ${after}
          order by r.id
          limit ${EXPORT_PAGE_SIZE}`)
      ).rows;
    });
  const initial = await page(0);
  return (async function* lines() {
    yield `\uFEFF${csvLine([
      'email',
      'status',
      'failure',
      'sent_at',
      'delivered_at',
      'bounced_at',
      'bounce_type',
      'complained_at',
      'unsubscribed_at',
      'first_opened_at',
      'opened_by_person_estimated',
      'opens',
      'first_clicked_at',
      'clicked_by_person_estimated',
      'clicks',
    ])}`;
    let rows = initial;
    for (;;) {
      for (const r of rows) {
        yield csvLine([
          r.email ?? '(contact deleted)',
          r.status,
          r.failure,
          iso(r.sent_at),
          iso(r.delivered_at),
          iso(r.bounced_at),
          r.bounce_type,
          iso(r.complained_at),
          iso(r.unsubscribed_at),
          iso(r.opened_at),
          r.human_opened_at ? 'yes' : 'no',
          r.open_count,
          iso(r.clicked_at),
          r.human_clicked_at ? 'yes' : 'no',
          r.click_count,
        ]);
      }
      const last = rows[rows.length - 1];
      if (!last || rows.length < EXPORT_PAGE_SIZE) return;
      rows = await page(Number(last.id));
    }
  })();
}

/** The audit log as the page shows it (staff rows without details), newest first. */
export async function auditCsv(scoped: Scoped, filters: AuditFilters): Promise<CsvLines> {
  const page = (after: { key: string; id: string } | null) =>
    scoped(({ tx, organisationId }) =>
      auditEntries(tx, organisationId, filters, after, EXPORT_PAGE_SIZE),
    );
  const initial = await page(null);
  const who = (e: (typeof initial)[number]) =>
    e.actorKind === 'member'
      ? `${e.actor!.name} <${e.actor!.email}>`
      : e.actorKind === 'api_key'
        ? `API key${e.apiKeyName ? `: ${e.apiKeyName}` : ''}`
        : {
            former_member: 'A former member',
            staff: 'Mailora staff',
            outside: 'Not a member',
            system: 'Mailora (automatic)',
          }[e.actorKind as 'former_member' | 'staff' | 'outside' | 'system'];
  return (async function* lines() {
    yield `\uFEFF${csvLine(['time', 'who', 'action', 'what', 'target_type', 'target_id', 'details', 'address'])}`;
    let rows = initial;
    for (;;) {
      for (const e of rows) {
        yield csvLine([
          e.createdAt,
          who(e),
          e.action,
          e.label,
          e.targetType,
          e.targetId,
          Object.keys(e.metadata).length ? JSON.stringify(e.metadata) : '',
          e.ipAddress,
        ]);
      }
      const last = rows[rows.length - 1];
      if (!last || rows.length < EXPORT_PAGE_SIZE) return;
      rows = await page({ key: last.key, id: String(last.id) });
    }
  })();
}
