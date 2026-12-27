/**
 * Who a campaign goes to (ADR-0009): contacts subscribed to its audience,
 * narrowed by its segment, minus its exclusions, and never anyone whose
 * address bounced, was suppressed, or is on the organisation's suppression
 * list. Evaluated as SQL each time; frozen into `campaign_recipients` only
 * when the campaign is queued.
 */
import { SQL, and, count, eq, inArray, sql } from 'drizzle-orm';
import type { CampaignIssue } from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import {
  audienceMemberships,
  audiences,
  campaignRecipients,
  contacts,
  segments,
  suppressedAddresses,
} from '../../db/schema/index.js';
import { compileSegment } from '../segments/compile.js';
import { findProblems, storedDefinition } from '../segments/service.js';

export interface RecipientSettings {
  audienceId: string | null;
  segmentId: string | null;
  excludeAudienceIds: string[];
  excludeSegmentIds: string[];
}

export interface RecipientSelection {
  /** Contacts in the audience (any status), within the segment. */
  scope: SQL;
  /** Of those, the ones the campaign may email. */
  eligible: SQL;
}

const issue = (field: CampaignIssue['field'], code: string, message: string): CampaignIssue => ({
  severity: 'error',
  field,
  code,
  message,
});

/** A saved segment's SQL, or an issue explaining why it cannot be used. */
async function segmentSql(
  tx: Transaction,
  organisationId: string,
  segmentId: string,
  field: 'segmentId' | 'excludeSegmentIds',
): Promise<SQL | CampaignIssue> {
  const [row] = await tx
    .select({ name: segments.name, definition: segments.definition })
    .from(segments)
    .where(and(eq(segments.organisationId, organisationId), eq(segments.id, segmentId)));
  const which = field === 'segmentId' ? 'The segment' : 'An excluded segment';
  if (!row) return issue(field, 'SEGMENT_MISSING', `${which} no longer exists. Choose another.`);
  const definition = storedDefinition(row.definition);
  const problems = definition ? await findProblems(tx, organisationId, definition) : [];
  if (!definition || problems.length > 0) {
    return issue(
      field,
      'SEGMENT_INVALID',
      `${which} “${row.name}” has conditions that need editing before it can be used.`,
    );
  }
  return compileSegment(organisationId, definition);
}

/**
 * The selection for these settings, or the problems that stop it being
 * evaluated. A problem never silently widens or narrows the recipients.
 */
export async function recipientSelection(
  tx: Transaction,
  organisationId: string,
  settings: RecipientSettings,
): Promise<RecipientSelection | { problems: CampaignIssue[] }> {
  const problems: CampaignIssue[] = [];
  if (!settings.audienceId) {
    problems.push(issue('audienceId', 'AUDIENCE_MISSING', 'Choose the audience to send to.'));
  } else {
    const [audience] = await tx
      .select({ id: audiences.id })
      .from(audiences)
      .where(
        and(eq(audiences.organisationId, organisationId), eq(audiences.id, settings.audienceId)),
      );
    if (!audience) {
      problems.push(
        issue('audienceId', 'AUDIENCE_MISSING', 'The audience no longer exists. Choose another.'),
      );
    }
  }
  if (settings.excludeAudienceIds.length > 0) {
    const found = await tx
      .select({ id: audiences.id })
      .from(audiences)
      .where(
        and(
          eq(audiences.organisationId, organisationId),
          inArray(audiences.id, settings.excludeAudienceIds),
        ),
      );
    if (found.length !== settings.excludeAudienceIds.length) {
      problems.push(
        issue(
          'excludeAudienceIds',
          'EXCLUSION_MISSING',
          'An excluded audience no longer exists. Remove it from the exclusions.',
        ),
      );
    }
  }
  const segment = settings.segmentId
    ? await segmentSql(tx, organisationId, settings.segmentId, 'segmentId')
    : null;
  if (segment && !(segment instanceof SQL)) problems.push(segment);
  const excluded: SQL[] = [];
  for (const id of settings.excludeSegmentIds) {
    const s = await segmentSql(tx, organisationId, id, 'excludeSegmentIds');
    if (s instanceof SQL) excluded.push(s);
    else problems.push(s);
  }
  if (problems.length > 0 || !settings.audienceId) return { problems };

  const inAudience = (status?: 'subscribed') => sql`exists (
    select 1 from ${audienceMemberships} m
    where m.organisation_id = ${organisationId}
      and m.audience_id = ${settings.audienceId}
      and m.contact_id = ${contacts.id}
      ${status ? sql`and m.status = ${status}` : sql``})`;

  const scope = and(
    eq(contacts.organisationId, organisationId),
    inAudience(),
    ...(segment instanceof SQL ? [segment] : []),
  )!;
  const eligible = and(
    scope,
    inAudience('subscribed'),
    eq(contacts.emailStatus, 'active'),
    // The suppression list keeps addresses (hashed) even after their contact
    // was deleted and re-added. Contacts store the address normalised, as
    // emailHash() expects.
    sql`not exists (
      select 1 from ${suppressedAddresses} s
      where s.organisation_id = ${organisationId}
        and s.email_hash = encode(sha256(convert_to(${contacts.email}, 'UTF8')), 'hex'))`,
    ...(settings.excludeAudienceIds.length > 0
      ? [
          sql`not exists (
            select 1 from ${audienceMemberships} x
            where x.organisation_id = ${organisationId}
              and x.contact_id = ${contacts.id}
              and x.audience_id in (${sql.join(
                settings.excludeAudienceIds.map((id) => sql`${id}::uuid`),
                sql`, `,
              )}))`,
        ]
      : []),
    // A condition that is unknown (NULL) for a contact must not let it through.
    ...excluded.map((s) => sql`not coalesce((${s}), false)`),
  )!;
  return { scope, eligible };
}

export async function countRecipients(
  tx: Transaction,
  selection: RecipientSelection,
): Promise<{ recipients: number; leftOut: number }> {
  const [row] = await tx
    .select({
      scope: count(),
      eligible: sql<number>`count(*) filter (where ${selection.eligible})`.mapWith(Number),
    })
    .from(contacts)
    .where(selection.scope);
  const scope = row?.scope ?? 0;
  const recipients = row?.eligible ?? 0;
  return { recipients, leftOut: scope - recipients };
}

/**
 * Freeze the recipients of a campaign being queued. Returns how many there
 * are. For an A/B test (ADR-0027) the same statement orders them at random,
 * gives the first `ceil(total × share)` the versions in turn and holds the
 * rest, so each row is written once.
 */
export async function freezeRecipients(
  tx: Transaction,
  organisationId: string,
  campaignId: string,
  selection: RecipientSelection,
  ab?: { testPercent: number; versions: number },
): Promise<number> {
  if (ab) {
    const inserted = await tx.execute<{ n: number }>(sql`
      with chosen as (
        select ${contacts.id} as id,
               row_number() over (order by random()) as rn,
               count(*) over () as total
        from ${contacts}
        where ${selection.eligible}
      ), sampled as (
        select id, rn, rn <= ceil(total * ${ab.testPercent}::numeric / 100) as in_sample
        from chosen
      ), added as (
        insert into ${campaignRecipients}
          (organisation_id, campaign_id, contact_id, status, ab_sample, variant)
        select ${organisationId}, ${campaignId}, id,
               case when in_sample then 'pending' else 'held' end,
               in_sample,
               case when in_sample then ((rn - 1) % ${ab.versions})::smallint end
        from sampled
        on conflict do nothing
        returning 1
      )
      select count(*)::int as n from added`);
    return inserted.rows[0]?.n ?? 0;
  }
  const inserted = await tx.execute<{ n: number }>(sql`
    with added as (
      insert into ${campaignRecipients} (organisation_id, campaign_id, contact_id)
      select ${organisationId}, ${campaignId}, ${contacts.id}
      from ${contacts}
      where ${selection.eligible}
      on conflict do nothing
      returning 1
    )
    select count(*)::int as n from added`);
  return inserted.rows[0]?.n ?? 0;
}
