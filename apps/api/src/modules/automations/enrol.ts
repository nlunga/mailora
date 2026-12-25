/**
 * Starting automations (ADR-0013). Contact changes are recorded through
 * `recordContactEvents`, which calls `enrolFromEvents` in the same
 * transaction: a contact enters an automation only if the change commits,
 * and the new run is in the database (the worker's queue) when it does.
 */
import { sql } from 'drizzle-orm';
import { AUTOMATION_LIMITS, type AutomationTrigger, type TriggerType } from '@mailora/shared';
import type { Transaction } from '../../db/client.js';

/** What enrolment needs from a contact event (a subset of `EventInput`). */
export interface TriggerEvent {
  contactId: string;
  kind: string;
  audienceId?: string | null;
  source: string;
  /** Details for triggers, not stored with the history. */
  trigger?: {
    tagIdsAdded?: string[];
    fields?: string[];
    formId?: string;
    /** An order or abandoned cart sent through the API (ADR-0015). */
    commerce?: 'order_placed' | 'cart_abandoned';
  };
}

type ListeningAutomation = {
  id: string;
  audience_id: string | null;
  published_trigger: AutomationTrigger;
};

/** The trigger types these events could start (none means no query at all). */
function triggerTypes(events: TriggerEvent[]): TriggerType[] {
  const types = new Set<TriggerType>();
  for (const e of events) {
    if (e.kind === 'subscribed' && e.audienceId) types.add('subscribed');
    if (e.trigger?.tagIdsAdded?.length) types.add('tag_added');
    if (e.trigger?.fields?.length) types.add('field_updated');
    if (e.trigger?.formId) types.add('form_submitted');
    if (e.trigger?.commerce) types.add(e.trigger.commerce);
  }
  return [...types];
}

function matches(trigger: AutomationTrigger, audienceId: string, e: TriggerEvent): boolean {
  switch (trigger.type) {
    case 'subscribed':
      // Imports start a "subscribes" automation only when it asks for them.
      return (
        e.kind === 'subscribed' &&
        e.audienceId === audienceId &&
        (e.source !== 'import' || trigger.includeImports)
      );
    case 'tag_added':
      return e.source !== 'import' && (e.trigger?.tagIdsAdded ?? []).includes(trigger.tagId);
    case 'field_updated':
      return e.source !== 'import' && (e.trigger?.fields ?? []).includes(trigger.field);
    case 'form_submitted':
      return e.trigger?.formId === trigger.formId;
    case 'order_placed':
    case 'cart_abandoned':
      return e.trigger?.commerce === trigger.type;
    default:
      return false;
  }
}

export async function enrolFromEvents(
  tx: Transaction,
  organisationId: string,
  events: TriggerEvent[],
): Promise<number> {
  const types = triggerTypes(events);
  if (types.length === 0) return 0;
  const listening = (
    await tx.execute<ListeningAutomation>(sql`
      select id, audience_id, published_trigger from automations
      where organisation_id = ${organisationId} and status = 'active'
        and published_trigger ->> 'type' in (${sql.join(
          types.map((t) => sql`${t}`),
          sql`, `,
        )})`)
  ).rows;
  if (listening.length === 0) return 0;
  const pairs = new Map<string, { automationId: string; contactId: string }>();
  for (const a of listening) {
    if (!a.audience_id) continue;
    for (const e of events) {
      if (matches(a.published_trigger, a.audience_id, e)) {
        pairs.set(`${a.id}:${e.contactId}`, { automationId: a.id, contactId: e.contactId });
      }
    }
  }
  return startRuns(tx, organisationId, [...pairs.values()]);
}

/**
 * Start runs for (automation, contact) pairs, at the automation's first step.
 * A contact enters only while subscribed to the automation's audience, never
 * twice at once, and again only if the automation allows it (and not within
 * `reentryHours` of the last time, which also stops two automations that
 * trigger each other from looping). With a yearly date trigger, "once" means
 * once a year. Returns how many started.
 */
export async function startRuns(
  tx: Transaction,
  organisationId: string,
  pairs: Array<{ automationId: string; contactId: string }>,
): Promise<number> {
  if (pairs.length === 0) return 0;
  const started = await tx.execute<{ n: number }>(sql`
    with added as (
      insert into automation_runs (organisation_id, automation_id, contact_id, status, node_id, wake_at)
      select ${organisationId}, x."automationId", x."contactId", 'active',
             a.published_graph ->> 'start', now()
      from jsonb_to_recordset(${JSON.stringify(pairs)}::jsonb)
        as x("automationId" uuid, "contactId" uuid)
      join automations a
        on a.organisation_id = ${organisationId} and a.id = x."automationId" and a.status = 'active'
      join audience_memberships m
        on m.organisation_id = ${organisationId} and m.audience_id = a.audience_id
       and m.contact_id = x."contactId" and m.status = 'subscribed'
      join contacts c
        on c.organisation_id = ${organisationId} and c.id = x."contactId" and c.email_status = 'active'
      where not exists (
        select 1 from automation_runs r
        where r.automation_id = x."automationId" and r.contact_id = x."contactId"
          and ((a.reentry = 'once'
                and not (a.published_trigger ->> 'type' = 'date'
                         and a.published_trigger ->> 'yearly' = 'true'))
               -- Yearly date triggers: "once" is once a year (AUD-206).
               or (a.reentry = 'once'
                   and r.entered_at > now() - make_interval(days => ${AUTOMATION_LIMITS.yearlyReentryDays}))
               or r.status in ('active', 'waiting')
               or r.entered_at > now() - make_interval(hours => ${AUTOMATION_LIMITS.reentryHours})))
      on conflict (automation_id, contact_id) where status in ('active', 'waiting') do nothing
      returning 1
    )
    select count(*)::int as n from added`);
  return started.rows[0]?.n ?? 0;
}
