import { eq, sql, type SQL } from 'drizzle-orm';
import type { ContactListQuery, SubscriberState, SubscriptionStatus } from '@mailora/shared';
import { contacts } from '../../db/schema/index.js';
import { escapeLike } from '../../lib/pagination.js';

export type ContactFilters = Pick<ContactListQuery, 'search' | 'audienceId' | 'tagId'> & {
  state?: SubscriberState | undefined;
};

/**
 * WHERE conditions for the contact list filters, shared by the list and the
 * CSV export so both always select the same contacts. Callers must have
 * checked that `audienceId` belongs to the organisation.
 */
export function contactFilterConditions(organisationId: string, query: ContactFilters): SQL[] {
  const where: SQL[] = [eq(contacts.organisationId, organisationId)];
  if (query.search) {
    // Lower-cased by PostgreSQL on both sides, so case folds consistently (AUD-078).
    const term = `%${escapeLike(query.search)}%`;
    where.push(sql`(${contacts.email} like lower(${term})
      or lower(coalesce(${contacts.firstName}, '') || ' ' || coalesce(${contacts.lastName}, '')) like lower(${term}))`);
  }
  if (query.tagId) {
    where.push(sql`exists (select 1 from contact_tags ct
      where ct.organisation_id = ${organisationId} and ct.contact_id = ${contacts.id} and ct.tag_id = ${query.tagId})`);
  }
  const inAudience = (
    status?: SubscriptionStatus,
  ) => sql`exists (select 1 from audience_memberships am
    where am.organisation_id = ${organisationId} and am.contact_id = ${contacts.id}
    ${query.audienceId ? sql`and am.audience_id = ${query.audienceId}` : sql``}
    ${status ? sql`and am.status = ${status}` : sql``})`;
  if (query.state === 'bounced' || query.state === 'suppressed') {
    where.push(eq(contacts.emailStatus, query.state));
    if (query.audienceId) where.push(inAudience());
  } else if (query.state) {
    where.push(eq(contacts.emailStatus, 'active'), inAudience(query.state));
  } else if (query.audienceId) {
    where.push(inAudience());
  }
  return where;
}
