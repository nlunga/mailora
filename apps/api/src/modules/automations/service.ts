/**
 * Automations (ADR-0013): loading, the checks that gate publishing, and the
 * figures shown with an automation.
 */
import { sql } from 'drizzle-orm';
import {
  graphIssues,
  graphReferences,
  isIsoDate,
  type AutomationCounts,
  type AutomationEmail,
  type AutomationGraph,
  type AutomationIssue,
  type AutomationReentry,
  type AutomationStatus,
  type AutomationTrigger,
  type CampaignStatus,
} from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import { notFound } from '../../lib/errors.js';
import { checkCampaign, type DomainPolicy } from '../campaigns/check.js';
import { findProblems } from '../segments/service.js';
import { webhookUrlProblem } from './webhook.js';
import { campaigns } from '../../db/schema/index.js';

export type AutomationRow = {
  id: string;
  name: string;
  status: AutomationStatus;
  audience_id: string | null;
  audience_name: string | null;
  trigger: AutomationTrigger;
  graph: AutomationGraph;
  published_trigger: AutomationTrigger | null;
  published_graph: AutomationGraph | null;
  reentry: AutomationReentry;
  revision: number;
  activated_at: Date | null;
  webhook_secret_enc: string | null;
  created_at: Date;
  updated_at: Date;
};

export async function loadAutomation(
  tx: Transaction,
  organisationId: string,
  id: string,
  options: { lock?: boolean } = {},
): Promise<AutomationRow> {
  const [row] = (
    await tx.execute<AutomationRow>(sql`
      select a.id, a.name, a.status, a.audience_id, au.name as audience_name, a.trigger, a.graph,
             a.published_trigger, a.published_graph, a.reentry, a.revision, a.activated_at,
             a.webhook_secret_enc, a.created_at, a.updated_at
      from automations a
      left join audiences au on au.organisation_id = a.organisation_id and au.id = a.audience_id
      where a.organisation_id = ${organisationId} and a.id = ${id}
      ${options.lock ? sql`for update of a` : sql``}`)
  ).rows;
  if (!row) throw notFound('Automation not found.');
  return row;
}

export type EmailRow = {
  id: string;
  design_id: string;
  name: string;
  subject: string;
  preheader: string;
  from_name: string;
  from_email: string;
  reply_to: string;
  track_opens: boolean;
  track_clicks: boolean;
  status: CampaignStatus;
  automation_retired_at: Date | null;
  sent: number | null;
  opens: number | null;
  clicks: number | null;
};

/** The automation's emails that are not retired, with their figures. */
export async function automationEmailRows(
  tx: Transaction,
  organisationId: string,
  automationId: string,
): Promise<EmailRow[]> {
  return (
    await tx.execute<EmailRow>(sql`
      select c.id, c.design_id, c.name, c.subject,
             coalesce(d.document -> 'settings' ->> 'preheader', '') as preheader,
             c.from_name, c.from_email, c.reply_to, c.track_opens, c.track_clicks, c.status,
             c.automation_retired_at, s.sent, s.opens_human_unique as opens,
             s.clicks_human_unique as clicks
      from campaigns c
      join email_designs d on d.organisation_id = c.organisation_id and d.id = c.design_id
      left join campaign_stats s on s.campaign_id = c.id
      where c.organisation_id = ${organisationId} and c.automation_id = ${automationId}
        and c.kind = 'automation' and c.automation_retired_at is null
      order by c.created_at`)
  ).rows;
}

export function toEmail(row: EmailRow): AutomationEmail {
  return {
    campaignId: row.id,
    designId: row.design_id,
    name: row.name,
    subject: row.subject,
    preheader: row.preheader,
    fromName: row.from_name,
    fromEmail: row.from_email,
    replyTo: row.reply_to,
    trackOpens: row.track_opens,
    trackClicks: row.track_clicks,
    status: row.status,
    sent: row.sent ?? 0,
    opensHumanUnique: row.opens ?? 0,
    clicksHumanUnique: row.clicks ?? 0,
  };
}

/** Contacts by run status, for one or more automations. */
export async function runCounts(
  tx: Transaction,
  organisationId: string,
  ids: string[],
): Promise<Map<string, AutomationCounts>> {
  const counts = new Map<string, AutomationCounts>();
  for (const id of ids) {
    counts.set(id, { entered: 0, inProgress: 0, completed: 0, exited: 0, failed: 0 });
  }
  if (ids.length === 0) return counts;
  const rows = // Kept by triggers on automation_runs (AUD-213): never a scan of the runs.
    (
      await tx.execute<{ automation_id: string; status: string; n: number }>(sql`
      select automation_id, status, n::int as n from automation_run_counts
      where organisation_id = ${organisationId}
        and automation_id in (${sql.join(
          ids.map((id) => sql`${id}`),
          sql`, `,
        )})
        and n <> 0`)
    ).rows;
  for (const r of rows) {
    const c = counts.get(r.automation_id)!;
    c.entered += r.n;
    if (r.status === 'active' || r.status === 'waiting') c.inProgress += r.n;
    else if (r.status === 'completed') c.completed += r.n;
    else if (r.status === 'failed') c.failed += r.n;
    else c.exited += r.n;
  }
  return counts;
}

/** Per step: contacts there now, and how many have done it. */
export async function stepCounts(
  tx: Transaction,
  organisationId: string,
  automationId: string,
): Promise<Record<string, { current: number; done: number }>> {
  const out: Record<string, { current: number; done: number }> = {};
  // Kept by triggers on automation_runs and automation_run_steps (AUD-213).
  const rows = (
    await tx.execute<{ node_id: string; current: number; done: number }>(sql`
      select node_id, current::int as current, done::int as done from automation_node_counts
      where organisation_id = ${organisationId} and automation_id = ${automationId}
        and (current <> 0 or done <> 0)`)
  ).rows;
  for (const r of rows) out[r.node_id] = { current: r.current, done: r.done };
  return out;
}

const issue = (
  nodeId: string | null,
  code: string,
  message: string,
  severity: 'error' | 'warning' = 'error',
): AutomationIssue => ({ severity, nodeId, code, message });

/**
 * Everything that stops the edited version being published, and warnings.
 * References are checked against the organisation's data as it stands.
 */
export async function automationIssues(
  tx: Transaction,
  organisationId: string,
  automation: Pick<AutomationRow, 'id' | 'audience_id' | 'trigger' | 'graph'>,
  domainPolicy: DomainPolicy,
): Promise<AutomationIssue[]> {
  const issues: AutomationIssue[] = [];
  if (!automation.audience_id) {
    issues.push(issue(null, 'AUDIENCE_MISSING', 'Choose the audience this automation is for.'));
  }
  const graph = automation.graph;
  const refs = graphReferences(graph);
  const trigger = automation.trigger;
  const tagIds = new Set(refs.tagIds);
  const fieldIds = new Set(refs.fieldIds);
  if (trigger.type === 'tag_added') tagIds.add(trigger.tagId);
  if (trigger.type === 'date') fieldIds.add(trigger.fieldId);
  if (
    trigger.type === 'field_updated' &&
    trigger.field !== 'first_name' &&
    trigger.field !== 'last_name'
  ) {
    fieldIds.add(trigger.field);
  }

  const known = await knownReferences(tx, organisationId, {
    tagIds: [...tagIds],
    fieldIds: [...fieldIds],
    audienceIds: [...refs.audienceIds],
  });

  // The trigger.
  if (trigger.type === 'tag_added' && !known.tags.has(trigger.tagId)) {
    issues.push(issue(null, 'TRIGGER_TAG', 'The trigger names a tag that was deleted.'));
  }
  if (trigger.type === 'date') {
    const type = known.fields.get(trigger.fieldId);
    if (!type)
      issues.push(issue(null, 'TRIGGER_FIELD', 'The trigger names a field that was deleted.'));
    else if (type !== 'date') {
      issues.push(issue(null, 'TRIGGER_FIELD', 'Choose a date field for a date trigger.'));
    }
  }
  if (
    trigger.type === 'field_updated' &&
    trigger.field !== 'first_name' &&
    trigger.field !== 'last_name' &&
    !known.fields.has(trigger.field)
  ) {
    issues.push(issue(null, 'TRIGGER_FIELD', 'The trigger names a field that was deleted.'));
  }
  if (trigger.type === 'campaign_activity') {
    const [c] = (
      await tx.execute<{ id: string }>(sql`
        select id from campaigns
        where organisation_id = ${organisationId} and id = ${trigger.campaignId} and kind = 'regular'`)
    ).rows;
    if (!c)
      issues.push(
        issue(null, 'TRIGGER_CAMPAIGN', 'The trigger names a campaign that was deleted.'),
      );
  }
  if (trigger.type === 'form_submitted') {
    const [f] = (
      await tx.execute<{ id: string }>(sql`
        select id from forms where organisation_id = ${organisationId} and id = ${trigger.formId}`)
    ).rows;
    if (!f) issues.push(issue(null, 'TRIGGER_FORM', 'The trigger names a form that was deleted.'));
  }

  // The workflow's shape, then each step's references.
  issues.push(...graphIssues(graph));
  const emails = new Map(
    (await automationEmailRows(tx, organisationId, automation.id)).map((e) => [e.id, e]),
  );
  for (const node of graph.nodes) {
    switch (node.type) {
      case 'add_tag':
      case 'remove_tag':
        if (!known.tags.has(node.config.tagId)) {
          issues.push(issue(node.id, 'STEP_TAG', 'Choose a tag: the one chosen was deleted.'));
        }
        break;
      case 'subscribe':
      case 'unsubscribe':
        if (!known.audiences.has(node.config.audienceId)) {
          issues.push(
            issue(node.id, 'STEP_AUDIENCE', 'Choose an audience: the one chosen was deleted.'),
          );
        }
        break;
      case 'update_field': {
        const { field, value } = node.config;
        if (field === 'first_name' || field === 'last_name') {
          if (typeof value !== 'string' && value !== null) {
            issues.push(issue(node.id, 'STEP_VALUE', 'Enter text for a name.'));
          }
          break;
        }
        const type = known.fields.get(field);
        if (!type) {
          issues.push(issue(node.id, 'STEP_FIELD', 'Choose a field: the one chosen was deleted.'));
        } else if (value !== null && !valueSuits(type, value)) {
          issues.push(issue(node.id, 'STEP_VALUE', `Enter a valid ${type} for this field.`));
        }
        break;
      }
      case 'webhook': {
        const problem = webhookUrlProblem(node.config.url);
        if (problem) issues.push(issue(node.id, 'STEP_WEBHOOK', problem));
        break;
      }
      case 'condition':
        if (node.config.rule.kind === 'segment') {
          const problems = await findProblems(tx, organisationId, node.config.rule.definition);
          if (problems.length > 0) {
            issues.push(
              issue(
                node.id,
                'STEP_CONDITION',
                'The condition names a tag, field or audience that was deleted.',
              ),
            );
          }
        }
        break;
      case 'send_email': {
        const email = emails.get(node.config.campaignId);
        if (!email) {
          issues.push(
            issue(
              node.id,
              'STEP_EMAIL',
              'This email was deleted. Remove the step or add a new email.',
            ),
          );
          break;
        }
        // A live email was checked when it was published.
        if (email.status !== 'draft') break;
        const [row] = await tx
          .select()
          .from(campaigns)
          .where(
            sql`${campaigns.organisationId} = ${organisationId} and ${campaigns.id} = ${email.id}`,
          );
        const [design] = (
          await tx.execute<{ document: Parameters<typeof checkCampaign>[3] }>(sql`
            select document from email_designs
            where organisation_id = ${organisationId} and id = ${email.design_id}`)
        ).rows;
        const check = await checkCampaign(
          tx,
          organisationId,
          {
            ...row!,
            audienceId: automation.audience_id,
            segmentId: null,
            excludeAudienceIds: [],
            excludeSegmentIds: [],
          },
          design!.document,
          { countRecipients: false, domainPolicy },
        );
        for (const i of check.issues) {
          if (i.severity === 'info') continue;
          issues.push(issue(node.id, `EMAIL_${i.code}`, i.message, i.severity));
        }
        break;
      }
      default:
        break;
    }
  }
  return issues;
}

function valueSuits(type: string, value: string | number | boolean): boolean {
  switch (type) {
    case 'text':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'date':
      return isIsoDate(value);
    default:
      return false;
  }
}

async function knownReferences(
  tx: Transaction,
  organisationId: string,
  ids: { tagIds: string[]; fieldIds: string[]; audienceIds: string[] },
) {
  const list = (values: string[]) =>
    values.length === 0
      ? sql`null::uuid`
      : sql.join(
          values.map((v) => sql`${v}::uuid`),
          sql`, `,
        );
  const tags = (
    await tx.execute<{ id: string }>(sql`
      select id from tags where organisation_id = ${organisationId} and id in (${list(ids.tagIds)})`)
  ).rows;
  const fields = (
    await tx.execute<{ id: string; type: string }>(sql`
      select id, type from custom_fields
      where organisation_id = ${organisationId} and id in (${list(ids.fieldIds)})`)
  ).rows;
  const audiences = (
    await tx.execute<{ id: string }>(sql`
      select id from audiences where organisation_id = ${organisationId} and id in (${list(ids.audienceIds)})`)
  ).rows;
  return {
    tags: new Set(tags.map((t) => t.id)),
    fields: new Map(fields.map((f) => [f.id, f.type])),
    audiences: new Set(audiences.map((a) => a.id)),
  };
}
