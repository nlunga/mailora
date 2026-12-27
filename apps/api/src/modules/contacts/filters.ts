import { eq, sql, type SQL } from 'drizzle-orm';
import type { ContactListQuery, SubscriberState, SubscriptionStatus } from '@mailora/shared';
import { contacts } from '../../db/schema/index.js';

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
  const term = searchTerm(query.search);
  if (term) {
    // "Starts with" on the email, its domain, "first last" and the last name
    // (AUD-338). starts_with is leakproof, so under FORCE RLS it still becomes
    // a range on the pattern indexes of these stored columns, where LIKE
    // '%term%' read every contact.
    // Normalised by PostgreSQL with the stored columns' own expression (runs
    // of white space to one space, trimmed, lower case), so both sides always
    // agree (AUD-078: JavaScript folds some letters differently). The
    // functions are immutable, so on a parameter they are folded to a
    // constant when the query is planned and the ranges still apply.
    const folded = sql`lower(btrim(regexp_replace(${term}, '[[:space:]]+', ' ', 'g')))`;
    where.push(sql`(starts_with(${contacts.email}, ${folded})
      or starts_with(${contacts.emailDomain}, ltrim(${folded}, '@'))
      or starts_with(${contacts.searchName}, ${folded})
      or starts_with(${contacts.searchLastName}, ${folded}))`);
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

/** The search box's text, or null when there is nothing to search for. */
export function searchTerm(search: string | undefined): string | null {
  return search?.trim() ? search : null;
}
