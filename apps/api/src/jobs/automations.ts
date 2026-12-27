/**
 * Automation execution (ADR-0013). `automation_runs` is the queue: a run is
 * due when it is active or waiting and its `wake_at` has passed. A tick
 * claims due runs (FOR UPDATE SKIP LOCKED, so workers never take the same
 * run) and moves each through its steps until it waits, finishes or reaches
 * a webhook. Every step is committed with the run's new position, so a crash
 * repeats at most the step in progress.
 *
 * Webhooks are called outside any transaction: the run is leased (its
 * `wake_at` moved a minute ahead) first, so a worker that dies mid-call
 * leaves the run to be retried. Webhooks are therefore delivered at least
 * once, with an idempotency key per run and step.
 */
import { sql } from 'drizzle-orm';
import {
  AUTOMATION_LIMITS,
  waitMinutes,
  type AutomationGraph,
  type AutomationNode,
  type AutomationTrigger,
} from '@mailora/shared';
import type { Database, Transaction } from '../db/client.js';
import { withTenant } from '../db/tenant.js';
import type { SecretBox } from '../lib/secret-box.js';
import { AppError } from '../lib/errors.js';
import { startRuns } from '../modules/automations/enrol.js';
import type { WebhookRequest, WebhookResult } from '../modules/automations/webhook.js';
import { OUTBOUND_LIMITS, type OutboundLimit } from '../lib/rate-store.js';
import { mergeAttributes, recordContactEvents } from '../modules/contacts/service.js';
import { compileSegment } from '../modules/segments/compile.js';
import { findProblems } from '../modules/segments/service.js';
import { campaignRecipients, contactTags } from '../db/schema/index.js';

export interface AutomationDeps {
  db: Database;
  secretBox: SecretBox;
  /** Queue a delivery run for an automation email, in the step's transaction. */
  enqueueDelivery: (
    tx: Transaction,
    job: { organisationId: string; campaignId: string },
  ) => Promise<void>;
  sendWebhook: (request: WebhookRequest) => Promise<WebhookResult>;
  /** Whether a request may go to this address now (AUD-203); absent, always. */
  outboundLimit?: OutboundLimit;
  /** Runs processed at once (AUTOMATION_CONCURRENCY). */
  concurrency: number;
  /** Called with ids and codes only (never addresses) when a run errors. */
  onError?: (err: unknown, context: { runId: number }) => void;
}

/** A webhook step holds its run this long; a worker that dies mid-call is retried after. */
export const WEBHOOK_LEASE_SECONDS = 60;
/** Back-off between webhook attempts, then between attempts after an unexpected error. */
export const RETRY_DELAYS_SECONDS = [60, 5 * 60, 30 * 60, 2 * 3600];
const retryDelay = (attempt: number) =>
  RETRY_DELAYS_SECONDS[Math.min(attempt - 1, RETRY_DELAYS_SECONDS.length - 1)]!;

export const WEBHOOK_SECRET_CONTEXT = (automationId: string) =>
  `automation-webhook:${automationId}`;

type RunRow = {
  id: number;
  automation_id: string;
  contact_id: string;
  status: 'active' | 'waiting';
  node_id: string | null;
  wake_at: Date | null;
  attempts: number;
  name: string;
  automation_status: string;
  audience_id: string | null;
  published_graph: AutomationGraph | null;
  webhook_secret_enc: string | null;
  email: string;
  first_name: string | null;
  last_name: string | null;
  attributes: Record<string, unknown>;
  email_status: string;
  subscribed: boolean;
};

type Pending = {
  runId: number;
  nodeId: string;
  attempt: number;
  request: WebhookRequest;
};

export interface TickOutcome {
  runs: number;
  steps: number;
  webhooks: number;
  /** Webhook calls held back by the per-host limit (AUD-203). */
  held: number;
  errors: number;
}

const EXIT_REASONS = {
  left_audience: 'They are no longer subscribed to the audience.',
  not_emailable: 'Their address unsubscribed, bounced or was suppressed.',
  audience_deleted: "The automation's audience was deleted.",
  step_removed: 'Their step was removed when the automation was changed.',
  segment_invalid: 'A condition names a tag, field or audience that was deleted.',
} as const;

async function logStep(
  tx: Transaction,
  run: Pick<RunRow, 'id' | 'automation_id'>,
  organisationId: string,
  node: { id: string; type: string },
  outcome: 'done' | 'skipped' | 'failed' | 'retrying' | 'waiting',
  detail: string | null = null,
) {
  await tx.execute(sql`
    insert into automation_run_steps
      (organisation_id, automation_id, run_id, node_id, node_type, outcome, detail)
    values (${organisationId}, ${run.automation_id}, ${run.id}, ${node.id}, ${node.type},
            ${outcome}, ${detail === null ? null : detail.slice(0, 300)})`);
}

async function finishRun(
  tx: Transaction,
  organisationId: string,
  runId: number,
  status: 'completed' | 'exited' | 'failed',
  reason: string | null,
) {
  await tx.execute(sql`
    update automation_runs
    set status = ${status}, node_id = case when ${status} = 'completed' then null else node_id end,
        wake_at = null, finished_at = now(), reason = ${reason === null ? null : reason.slice(0, 300)}
    where organisation_id = ${organisationId} and id = ${runId}`);
}

/** Lock the run and its contact if the run is still due, with what its steps need. */
async function lockDueRun(tx: Transaction, organisationId: string, runId: number) {
  const [run] = (
    await tx.execute<RunRow>(sql`
      select r.id, r.automation_id, r.contact_id, r.status, r.node_id, r.wake_at, r.attempts,
             a.name, a.status as automation_status, a.audience_id, a.published_graph,
             a.webhook_secret_enc,
             c.email, c.first_name, c.last_name, c.attributes, c.email_status,
             exists (
               select 1 from audience_memberships m
               where m.organisation_id = r.organisation_id and m.audience_id = a.audience_id
                 and m.contact_id = r.contact_id and m.status = 'subscribed'
             ) as subscribed
      from automation_runs r
      join automations a on a.organisation_id = r.organisation_id and a.id = r.automation_id
      join contacts c on c.organisation_id = r.organisation_id and c.id = r.contact_id
      where r.organisation_id = ${organisationId} and r.id = ${runId}
        and r.status in ('active', 'waiting') and r.wake_at <= now()
      -- The contact too, as the other membership writers do (AUD-051): its
      -- email status stays as read until the step commits (ADR-0021). A run
      -- whose contact is busy waits for the next tick.
      for update of r, c skip locked`)
  ).rows;
  return run ?? null;
}

async function moveTo(tx: Transaction, organisationId: string, runId: number, next: string | null) {
  if (next === null) {
    await finishRun(tx, organisationId, runId, 'completed', null);
    return;
  }
  await tx.execute(sql`
    update automation_runs
    set node_id = ${next}, status = 'active', attempts = 0, wake_at = now()
    where organisation_id = ${organisationId} and id = ${runId}`);
}

/** Why the contact should leave now, if they should. */
function exitReason(run: RunRow): string | null {
  if (!run.audience_id) return EXIT_REASONS.audience_deleted;
  if (run.email_status !== 'active') return EXIT_REASONS.not_emailable;
  if (!run.subscribed) return EXIT_REASONS.left_audience;
  return null;
}

async function evaluateCondition(
  tx: Transaction,
  organisationId: string,
  run: RunRow,
  node: Extract<AutomationNode, { type: 'condition' }>,
  graph: AutomationGraph,
): Promise<boolean | 'invalid'> {
  const rule = node.config.rule;
  if (rule.kind === 'email_activity') {
    const target = graph.nodes.find((n) => n.id === rule.nodeId);
    if (!target || target.type !== 'send_email') return false;
    const column = rule.action === 'opened' ? sql`human_opened_at` : sql`human_clicked_at`;
    // Matched by the step that sent it, not the step's current email: a revised
    // and republished email is a new campaign, but this run's send is under the
    // old one (AUD-207). One send per step per run (a tree has no loops).
    const [row] = (
      await tx.execute<{ yes: boolean }>(sql`
        select ${column} is not null as yes from campaign_recipients
        where organisation_id = ${organisationId} and run_id = ${run.id}
          and node_id = ${rule.nodeId}
          and campaign_id in (select id from campaigns
                              where organisation_id = ${organisationId}
                                and automation_id = ${run.automation_id})
        limit 1`)
    ).rows;
    return row?.yes ?? false;
  }
  // The same rules as segments, for this one contact.
  if ((await findProblems(tx, organisationId, rule.definition)).length > 0) return 'invalid';
  const [row] = (
    await tx.execute<{ yes: boolean }>(sql`
      select exists (
        select 1 from contacts
        where contacts.organisation_id = ${organisationId} and contacts.id = ${run.contact_id}
          and ${compileSegment(organisationId, rule.definition)}
      ) as yes`)
  ).rows;
  return row?.yes ?? false;
}

const fieldColumn = { first_name: sql`first_name`, last_name: sql`last_name` } as const;

/**
 * Run one step that needs no outside call. Returns the next step, `wait` to
 * stop here, or `exit`/`fail` with a reason.
 */
async function runStep(
  tx: Transaction,
  organisationId: string,
  run: RunRow,
  node: AutomationNode,
  graph: AutomationGraph,
  deps: AutomationDeps,
): Promise<{ next: string | null } | { stop: true }> {
  const ctx = { organisationId, actorUserId: null, ipAddress: null };
  const history = { automationId: run.automation_id, automationName: run.name };
  switch (node.type) {
    case 'wait': {
      if (run.status === 'waiting' && run.node_id === node.id) {
        await logStep(tx, run, organisationId, node, 'done');
        return { next: node.next };
      }
      const minutes = waitMinutes(node.config.amount, node.config.unit);
      await tx.execute(sql`
        update automation_runs
        set status = 'waiting', node_id = ${node.id}, attempts = 0,
            wake_at = now() + make_interval(mins => ${minutes})
        where organisation_id = ${organisationId} and id = ${run.id}`);
      await logStep(tx, run, organisationId, node, 'waiting');
      return { stop: true };
    }
    case 'send_email': {
      const [campaign] = (
        await tx.execute<{ status: string }>(sql`
          select status from campaigns
          where organisation_id = ${organisationId} and id = ${node.config.campaignId}
            and automation_id = ${run.automation_id} and kind = 'automation'`)
      ).rows;
      if (!campaign || (campaign.status !== 'sending' && campaign.status !== 'paused')) {
        await logStep(tx, run, organisationId, node, 'skipped', 'The email is not live.');
        return { next: node.next };
      }
      // Delivery re-checks consent and suppression at send time, as for campaigns.
      await tx
        .insert(campaignRecipients)
        .values({
          organisationId,
          campaignId: node.config.campaignId,
          contactId: run.contact_id,
          runId: run.id,
          nodeId: node.id,
        })
        .onConflictDoNothing({
          target: [campaignRecipients.campaignId, campaignRecipients.runId],
          where: sql`run_id is not null`,
        });
      if (campaign.status === 'sending') {
        await deps.enqueueDelivery(tx, { organisationId, campaignId: node.config.campaignId });
      }
      await logStep(
        tx,
        run,
        organisationId,
        node,
        'done',
        campaign.status === 'paused' ? 'Queued; sending is paused.' : 'Queued for sending.',
      );
      return { next: node.next };
    }
    case 'condition': {
      const result = await evaluateCondition(tx, organisationId, run, node, graph);
      if (result === 'invalid') {
        await logStep(tx, run, organisationId, node, 'failed', EXIT_REASONS.segment_invalid);
        await finishRun(tx, organisationId, run.id, 'failed', EXIT_REASONS.segment_invalid);
        return { stop: true };
      }
      await logStep(tx, run, organisationId, node, 'done', result ? 'Yes' : 'No');
      return { next: result ? node.yes : node.no };
    }
    case 'add_tag':
    case 'remove_tag': {
      const [tag] = (
        await tx.execute<{ name: string }>(sql`
          select name from tags where organisation_id = ${organisationId} and id = ${node.config.tagId}`)
      ).rows;
      if (!tag) {
        await logStep(tx, run, organisationId, node, 'skipped', 'The tag was deleted.');
        return { next: node.next };
      }
      const changed =
        node.type === 'add_tag'
          ? await tx
              .insert(contactTags)
              .values({ organisationId, contactId: run.contact_id, tagId: node.config.tagId })
              .onConflictDoNothing()
              .returning({ id: contactTags.tagId })
          : (
              await tx.execute<{ id: string }>(sql`
                delete from contact_tags
                where organisation_id = ${organisationId} and contact_id = ${run.contact_id}
                  and tag_id = ${node.config.tagId}
                returning tag_id as id`)
            ).rows;
      if (changed.length > 0) {
        await recordContactEvents(tx, ctx, [
          {
            contactId: run.contact_id,
            kind: 'tags_changed',
            source: 'automation',
            metadata: {
              [node.type === 'add_tag' ? 'added' : 'removed']: [tag.name],
              ...history,
            },
            ...(node.type === 'add_tag' ? { trigger: { tagIdsAdded: [node.config.tagId] } } : {}),
          },
        ]);
      }
      await logStep(tx, run, organisationId, node, 'done', changed.length ? null : 'No change.');
      return { next: node.next };
    }
    case 'update_field': {
      const { field, value } = node.config;
      let fields: string[];
      if (field === 'first_name' || field === 'last_name') {
        const text = value === null ? null : String(value).trim() || null;
        const current = field === 'first_name' ? run.first_name : run.last_name;
        if (current === text) {
          await logStep(tx, run, organisationId, node, 'done', 'No change.');
          return { next: node.next };
        }
        await tx.execute(sql`
          update contacts set ${fieldColumn[field]} = ${text}, updated_at = now()
          where organisation_id = ${organisationId} and id = ${run.contact_id}`);
        fields = [field];
      } else {
        let merged: Record<string, unknown>;
        try {
          merged = await mergeAttributes(tx, organisationId, run.attributes, { [field]: value });
        } catch (err) {
          if (!(err instanceof AppError)) throw err;
          await logStep(
            tx,
            run,
            organisationId,
            node,
            'skipped',
            'The field was deleted, or the value does not suit its type.',
          );
          return { next: node.next };
        }
        if (JSON.stringify(merged[field]) === JSON.stringify(run.attributes[field])) {
          await logStep(tx, run, organisationId, node, 'done', 'No change.');
          return { next: node.next };
        }
        await tx.execute(sql`
          update contacts set attributes = ${JSON.stringify(merged)}::jsonb, updated_at = now()
          where organisation_id = ${organisationId} and id = ${run.contact_id}`);
        fields = [field];
      }
      // History records which fields changed, never their values.
      await recordContactEvents(tx, ctx, [
        {
          contactId: run.contact_id,
          kind: 'updated',
          source: 'automation',
          metadata: {
            fields: fields.map((f) =>
              f === 'first_name' ? 'firstName' : f === 'last_name' ? 'lastName' : 'attributes',
            ),
            ...history,
          },
          trigger: { fields },
        },
      ]);
      await logStep(tx, run, organisationId, node, 'done');
      return { next: node.next };
    }
    case 'subscribe':
    case 'unsubscribe': {
      const audienceId = node.config.audienceId;
      const [audience] = (
        await tx.execute<{ id: string }>(sql`
          select id from audiences where organisation_id = ${organisationId} and id = ${audienceId}`)
      ).rows;
      if (!audience) {
        await logStep(tx, run, organisationId, node, 'skipped', 'The audience was deleted.');
        return { next: node.next };
      }
      const [member] = (
        await tx.execute<{ status: string; unsubscribed_at: Date | null }>(sql`
          select status, unsubscribed_at from audience_memberships
          where organisation_id = ${organisationId} and audience_id = ${audienceId}
            and contact_id = ${run.contact_id}
          for update`)
      ).rows;
      if (node.type === 'subscribe') {
        // The consent rules of manual subscribes, and stricter: never anyone
        // who unsubscribed there (AUD-045), and never someone still to confirm.
        const refused = !member
          ? null
          : member.status === 'subscribed'
            ? 'Already subscribed.'
            : member.unsubscribed_at || member.status === 'unsubscribed'
              ? 'They unsubscribed from that audience before, so they are not added back.'
              : member.status === 'pending'
                ? 'They have not confirmed their subscription yet.'
                : null;
        if (refused) {
          const outcome = member?.status === 'subscribed' ? 'done' : 'skipped';
          await logStep(tx, run, organisationId, node, outcome, refused);
          return { next: node.next };
        }
        if (run.email_status !== 'active') {
          await logStep(tx, run, organisationId, node, 'skipped', EXIT_REASONS.not_emailable);
          return { next: node.next };
        }
        await tx.execute(sql`
          insert into audience_memberships
            (organisation_id, audience_id, contact_id, status, source, status_changed_at, subscribed_at)
          values (${organisationId}, ${audienceId}, ${run.contact_id}, 'subscribed', 'automation', now(), now())
          on conflict (audience_id, contact_id) do update
            set status = 'subscribed', source = 'automation', status_changed_at = now(),
                subscribed_at = now()`);
        await recordContactEvents(tx, ctx, [
          {
            contactId: run.contact_id,
            kind: 'subscribed',
            audienceId,
            source: 'automation',
            metadata: {
              ...(member ? { from: member.status } : {}),
              consent: 'attested_by_team_member',
              ...history,
            },
          },
        ]);
        await logStep(tx, run, organisationId, node, 'done');
        return { next: node.next };
      }
      if (!member || member.status === 'unsubscribed') {
        await logStep(tx, run, organisationId, node, 'done', 'Not subscribed there.');
        return { next: node.next };
      }
      await tx.execute(sql`
        update audience_memberships
        set status = 'unsubscribed', source = 'automation', status_changed_at = now(),
            unsubscribed_at = now()
        where organisation_id = ${organisationId} and audience_id = ${audienceId}
          and contact_id = ${run.contact_id}`);
      await recordContactEvents(tx, ctx, [
        {
          contactId: run.contact_id,
          kind: 'unsubscribed',
          audienceId,
          source: 'automation',
          metadata: { from: member.status, ...history },
        },
      ]);
      await logStep(tx, run, organisationId, node, 'done');
      return { next: node.next };
    }
    case 'webhook':
      throw new Error('webhook steps are run by advance()');
  }
}

/**
 * Move one run forward inside one transaction, until it waits, finishes,
 * yields or reaches a webhook (returned, to be called outside it).
 */
async function advance(
  deps: AutomationDeps,
  organisationId: string,
  runId: number,
): Promise<{ steps: number; webhook: Pending | null; claimed: boolean }> {
  return withTenant(deps.db, { organisationId, userId: null }, async (tx) => {
    const run = await lockDueRun(tx, organisationId, runId);
    if (!run) return { steps: 0, webhook: null, claimed: false };
    // A paused automation keeps its contacts where they are.
    if (run.automation_status !== 'active' || !run.published_graph) {
      return { steps: 0, webhook: null, claimed: false };
    }
    const graph = run.published_graph;
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    let steps = 0;
    let nodeId = run.node_id;
    let current: RunRow = run;
    while (nodeId !== null) {
      const reason = exitReason(current);
      if (reason) {
        await finishRun(tx, organisationId, run.id, 'exited', reason);
        return { steps, webhook: null, claimed: true };
      }
      const node = byId.get(nodeId);
      if (!node) {
        await finishRun(tx, organisationId, run.id, 'exited', EXIT_REASONS.step_removed);
        return { steps, webhook: null, claimed: true };
      }
      if (steps >= AUTOMATION_LIMITS.stepsPerTurn) {
        // Bounded work per turn; it carries on in the next.
        await tx.execute(sql`
          update automation_runs set node_id = ${nodeId}, status = 'active', wake_at = now()
          where organisation_id = ${organisationId} and id = ${run.id}`);
        return { steps, webhook: null, claimed: true };
      }
      if (node.type === 'webhook') {
        if (current.node_id !== node.id) {
          await tx.execute(sql`
            update automation_runs set node_id = ${node.id}, status = 'active', attempts = 0
            where organisation_id = ${organisationId} and id = ${run.id}`);
          current = { ...current, node_id: node.id, attempts: 0, status: 'active' };
        }
        // Lease the run for the call.
        await tx.execute(sql`
          update automation_runs
          set wake_at = now() + make_interval(secs => ${WEBHOOK_LEASE_SECONDS})
          where organisation_id = ${organisationId} and id = ${run.id}`);
        const secret = run.webhook_secret_enc
          ? deps.secretBox.open(run.webhook_secret_enc, WEBHOOK_SECRET_CONTEXT(run.automation_id))
          : '';
        const attempt = current.attempts + 1;
        const body = JSON.stringify({
          type: 'automation.step',
          automation: { id: run.automation_id, name: run.name },
          step: { id: node.id },
          run: { id: String(run.id), attempt },
          contact: {
            id: run.contact_id,
            email: run.email,
            firstName: run.first_name,
            lastName: run.last_name,
          },
          sentAt: new Date().toISOString(),
        });
        return {
          steps,
          claimed: true,
          webhook: {
            runId: run.id,
            nodeId: node.id,
            attempt,
            request: {
              url: node.config.url,
              body,
              secret,
              idempotencyKey: `${run.id}-${node.id}`,
            },
          },
        };
      }
      const result = await runStep(tx, organisationId, current, node, graph, deps);
      steps += 1;
      if ('stop' in result) return { steps, webhook: null, claimed: true };
      if (result.next === null) {
        await finishRun(tx, organisationId, run.id, 'completed', null);
        return { steps, webhook: null, claimed: true };
      }
      nodeId = result.next;
      // An action above may have changed the contact (an unsubscribe step).
      const [fresh] = (
        await tx.execute<
          Pick<RunRow, 'email_status' | 'subscribed' | 'first_name' | 'last_name' | 'attributes'>
        >(sql`
          select c.email_status, c.first_name, c.last_name, c.attributes,
                 exists (
                   select 1 from audience_memberships m
                   where m.organisation_id = ${organisationId} and m.audience_id = ${run.audience_id}
                     and m.contact_id = c.id and m.status = 'subscribed'
                 ) as subscribed
          from contacts c where c.organisation_id = ${organisationId} and c.id = ${run.contact_id}`)
      ).rows;
      current = { ...current, ...fresh!, node_id: nodeId, status: 'active', attempts: 0 };
      await tx.execute(sql`
        update automation_runs set node_id = ${nodeId}, status = 'active', attempts = 0
        where organisation_id = ${organisationId} and id = ${run.id}`);
    }
    return { steps, webhook: null, claimed: true };
  });
}

/** Record a webhook call's result, and move the run on or schedule a retry. */
async function settleWebhook(
  deps: AutomationDeps,
  organisationId: string,
  pending: Pending,
  result: WebhookResult,
): Promise<boolean> {
  return withTenant(deps.db, { organisationId, userId: null }, async (tx) => {
    const [run] = (
      await tx.execute<{
        id: number;
        automation_id: string;
        node_id: string | null;
        status: string;
        published_graph: AutomationGraph | null;
      }>(sql`
        select r.id, r.automation_id, r.node_id, r.status, a.published_graph
        from automation_runs r
        join automations a on a.organisation_id = r.organisation_id and a.id = r.automation_id
        where r.organisation_id = ${organisationId} and r.id = ${pending.runId}
        for update of r`)
    ).rows;
    // Cancelled, or moved on by someone else while the call was out: nothing to do.
    if (!run || run.status !== 'active' || run.node_id !== pending.nodeId) return false;
    const node = run.published_graph?.nodes.find((n) => n.id === pending.nodeId);
    const step = { id: pending.nodeId, type: 'webhook' };
    // A publish removed the step while the call was out: record what the call did,
    // then the contact leaves, as anywhere else a step is removed (AUD-215). Never
    // completed (nothing after it ran) and never retried (the step is gone).
    if (!node || node.type !== 'webhook') {
      await logStep(
        tx,
        run,
        organisationId,
        step,
        result.ok ? 'done' : 'failed',
        result.ok ? `HTTP ${result.status}` : result.detail,
      );
      await finishRun(tx, organisationId, run.id, 'exited', EXIT_REASONS.step_removed);
      return false;
    }
    if (result.ok) {
      await logStep(tx, run, organisationId, step, 'done', `HTTP ${result.status}`);
      await moveTo(tx, organisationId, run.id, node.next);
      return true;
    }
    if (!result.retry || pending.attempt >= AUTOMATION_LIMITS.webhookAttempts) {
      await logStep(tx, run, organisationId, step, 'failed', result.detail);
      await finishRun(tx, organisationId, run.id, 'failed', `Webhook: ${result.detail}`);
      return false;
    }
    const delay = retryDelay(pending.attempt);
    await logStep(
      tx,
      run,
      organisationId,
      step,
      'retrying',
      `${result.detail} Trying again in ${Math.round(delay / 60)} min.`,
    );
    await tx.execute(sql`
      update automation_runs
      set attempts = ${pending.attempt}, wake_at = now() + make_interval(secs => ${delay})
      where organisation_id = ${organisationId} and id = ${run.id}`);
    return false;
  });
}

/** An unexpected error: back off, and fail the run after the last attempt. */
async function recordRunError(deps: AutomationDeps, organisationId: string, runId: number) {
  await withTenant(deps.db, { organisationId, userId: null }, async (tx) => {
    const [run] = (
      await tx.execute<{ attempts: number; status: string }>(sql`
        select attempts, status from automation_runs
        where organisation_id = ${organisationId} and id = ${runId} for update`)
    ).rows;
    if (!run || (run.status !== 'active' && run.status !== 'waiting')) return;
    const attempt = run.attempts + 1;
    if (attempt >= AUTOMATION_LIMITS.webhookAttempts) {
      await finishRun(
        tx,
        organisationId,
        runId,
        'failed',
        'An unexpected error stopped this step. Contact support if it continues.',
      );
      return;
    }
    await tx.execute(sql`
      update automation_runs
      set attempts = ${attempt}, wake_at = now() + make_interval(secs => ${retryDelay(attempt)})
      where organisation_id = ${organisationId} and id = ${runId}`);
  });
}

async function processRun(
  deps: AutomationDeps,
  organisationId: string,
  runId: number,
  totals: TickOutcome,
) {
  try {
    for (let turn = 0; turn < 10; turn++) {
      const { steps, webhook, claimed } = await advance(deps, organisationId, runId);
      if (claimed && turn === 0) totals.runs += 1;
      totals.steps += steps;
      if (!webhook) return;
      // Too many requests to this host just now: the run waits and tries
      // again, without spending one of its attempts (AUD-203).
      if (deps.outboundLimit && !(await deps.outboundLimit(organisationId, webhook.request.url))) {
        await withTenant(deps.db, { organisationId, userId: null }, (tx) =>
          tx.execute(sql`
            update automation_runs
            set wake_at = now() + make_interval(secs => ${OUTBOUND_LIMITS.holdSeconds})
            where organisation_id = ${organisationId} and id = ${runId}`),
        );
        totals.held += 1;
        return;
      }
      totals.webhooks += 1;
      const result = await deps.sendWebhook(webhook.request);
      const moved = await settleWebhook(deps, organisationId, webhook, result);
      if (!moved) return;
    }
  } catch (err) {
    totals.errors += 1;
    deps.onError?.(err, { runId });
    await recordRunError(deps, organisationId, runId).catch(() => undefined);
  }
}

/** Run `fn` over `items` with at most `limit` at a time. */
async function pool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const item = items[next++]!;
      await fn(item);
    }
  });
  await Promise.all(workers);
}

/**
 * Process due runs, in batches, for up to `budgetMs`. Called by the
 * `automations.tick` job (a few seconds apart) and safe to run on several
 * workers at once.
 */
export async function handleAutomationTick(
  deps: AutomationDeps,
  options: { batchSize?: number; budgetMs?: number } = {},
): Promise<TickOutcome> {
  const batchSize = options.batchSize ?? 200;
  const budgetMs = options.budgetMs ?? 45_000;
  const started = Date.now();
  const totals: TickOutcome = { runs: 0, steps: 0, webhooks: 0, held: 0, errors: 0 };
  while (Date.now() - started < budgetMs) {
    const due = (
      await deps.db.execute<{ organisation_id: string; run_id: string | number }>(
        sql`select organisation_id, run_id from app_due_automation_runs(${batchSize})`,
      )
    ).rows;
    if (due.length === 0) break;
    const before = totals.runs + totals.errors;
    await pool(due, deps.concurrency, (r) =>
      processRun(deps, r.organisation_id, Number(r.run_id), totals),
    );
    // Every due run was held by another worker: let it work.
    if (totals.runs + totals.errors === before) break;
    // A short batch does not mean nothing else is due: each organisation's share
    // of a batch is capped (AUD-208), so look again until none are left.
  }
  return totals;
}

export interface SweepOutcome {
  automations: number;
  started: number;
  errors: number;
}

const SWEEP_BATCH = 5000;

/**
 * Triggers that are found rather than told: dates (once a day per
 * automation, in UTC like segment dates) and campaign opens or clicks (from a
 * watermark, a minute behind now so slow commits are not skipped).
 */
export async function handleAutomationSweep(
  db: Database,
  onError?: (err: unknown, context: { automationId: string }) => void,
  options: { pageSize?: number } = {},
): Promise<SweepOutcome> {
  const pageSize = options.pageSize ?? SWEPT_PAGE;
  let started = 0;
  let errors = 0;
  let automations = 0;
  // Every due automation, a page at a time (AUD-214); the function leaves out
  // date automations already swept today. One sweep runs at a time (singleton).
  let after: string | null = null;
  for (;;) {
    const rows: Array<{ organisation_id: string; automation_id: string }> = (
      await db.execute<{ organisation_id: string; automation_id: string }>(
        sql`select organisation_id, automation_id
            from app_swept_automations(${after}::uuid, ${pageSize})`,
      )
    ).rows;
    if (rows.length === 0) break;
    automations += rows.length;
    after = rows[rows.length - 1]!.automation_id;
    errors += await sweepPage(db, rows, onError, (n) => (started += n));
    if (rows.length < pageSize) break;
  }
  return { automations, started, errors };
}

/** Automations listed per call of `app_swept_automations`. */
const SWEPT_PAGE = 500;

async function sweepPage(
  db: Database,
  rows: Array<{ organisation_id: string; automation_id: string }>,
  onError: ((err: unknown, context: { automationId: string }) => void) | undefined,
  addStarted: (n: number) => void,
): Promise<number> {
  let errors = 0;
  for (const row of rows) {
    // Each automation in its own transaction and try: one that fails (bad data,
    // a deleted reference) must never stop the others from being swept.
    try {
      addStarted(
        await withTenant(db, { organisationId: row.organisation_id, userId: null }, (tx) =>
          sweepAutomation(tx, row.organisation_id, row.automation_id),
        ),
      );
    } catch (err) {
      errors += 1;
      onError?.(err, { automationId: row.automation_id });
    }
  }
  return errors;
}

async function sweepAutomation(
  tx: Transaction,
  organisationId: string,
  automationId: string,
): Promise<number> {
  const [a] = (
    await tx.execute<{
      published_trigger: AutomationTrigger;
      audience_id: string | null;
      date_swept_on: string | null;
      activity_watermark: Date | null;
      today: string;
      /** As text: node-pg's Date would drop PostgreSQL's microseconds. */
      bound: string;
    }>(sql`
      select published_trigger, audience_id, date_swept_on::text, activity_watermark,
             (now() at time zone 'UTC')::date::text as today, (now() - interval '1 minute')::text as bound
      from automations
      where organisation_id = ${organisationId} and id = ${automationId} and status = 'active'
      for update skip locked`)
  ).rows;
  if (!a || !a.audience_id) return 0;
  const trigger = a.published_trigger;
  // Suspended by a platform administrator (ADR-0017): nobody enrols, and the
  // dates and activity that pass meanwhile are not caught up on afterwards.
  const [org] = (
    await tx.execute<{ status: string }>(
      sql`select status from organisations where id = ${organisationId}`,
    )
  ).rows;
  if (org?.status !== 'active') {
    if (trigger.type === 'date') {
      await tx.execute(sql`
        update automations set date_swept_on = ${a.today}::date
        where organisation_id = ${organisationId} and id = ${automationId}`);
    } else if (trigger.type === 'campaign_activity') {
      const bound = sql`${a.bound}::timestamptz`;
      await tx.execute(sql`
        update automations
        set activity_watermark = greatest(coalesce(activity_watermark, ${bound}), ${bound})
        where organisation_id = ${organisationId} and id = ${automationId}`);
    }
    return 0;
  }
  if (trigger.type === 'date') {
    if (a.date_swept_on === a.today) return 0;
    // The contact's date plus the offset is today: their date is today minus the offset.
    // Compared as text, never cast: a stored value PostgreSQL cannot read as a date
    // (year 0000, say) must not fail the sweep (AUD-205).
    const target = sql`(${a.today}::date - ${trigger.offsetDays}::int)`;
    const value = sql`(c.attributes ->> ${trigger.fieldId})`;
    const monthDay = sql`substr(${value}, 6, 5)`;
    const matchesDate = trigger.yearly
      ? sql`(${monthDay} = to_char(${target}, 'MM-DD')
             or (${monthDay} = '02-29' and to_char(${target}, 'MM-DD') = '02-28'
                 and not (extract(year from ${target})::int % 4 = 0
                          and (extract(year from ${target})::int % 100 <> 0
                               or extract(year from ${target})::int % 400 = 0))))`
      : sql`${value} = to_char(${target}, 'YYYY-MM-DD')`;
    let total = 0;
    let after = '00000000-0000-0000-0000-000000000000';
    for (;;) {
      const ids = (
        await tx.execute<{ id: string }>(sql`
          select c.id from contacts c
          join audience_memberships m
            on m.organisation_id = c.organisation_id and m.contact_id = c.id
           and m.audience_id = ${a.audience_id} and m.status = 'subscribed'
          where c.organisation_id = ${organisationId} and c.email_status = 'active'
            and c.id > ${after}
            and ${value} ~ '^\\d{4}-\\d{2}-\\d{2}$'
            and ${matchesDate}
          order by c.id
          limit ${SWEEP_BATCH}`)
      ).rows;
      if (ids.length === 0) break;
      total += await startRuns(
        tx,
        organisationId,
        ids.map((r) => ({ automationId, contactId: r.id })),
      );
      after = ids[ids.length - 1]!.id;
      if (ids.length < SWEEP_BATCH) break;
    }
    await tx.execute(sql`
      update automations set date_swept_on = ${a.today}::date
      where organisation_id = ${organisationId} and id = ${automationId}`);
    return total;
  }
  if (trigger.type === 'campaign_activity') {
    const column = trigger.action === 'opened' ? sql`human_opened_at` : sql`human_clicked_at`;
    // Timestamps stay in PostgreSQL or as text: node-pg's Date would drop the
    // microseconds, and a watermark a fraction early re-reads rows forever.
    const bound = sql`${a.bound}::timestamptz`;
    const rows = (
      await tx.execute<{ contact_id: string; at: string }>(sql`
        select r.contact_id, r.${column}::text as at
        from campaign_recipients r
        join automations a on a.organisation_id = r.organisation_id and a.id = ${automationId}
        where r.organisation_id = ${organisationId} and r.campaign_id = ${trigger.campaignId}
          and r.contact_id is not null
          and r.${column} > coalesce(a.activity_watermark, ${bound}) and r.${column} <= ${bound}
        order by r.${column}
        limit ${SWEEP_BATCH}`)
    ).rows;
    const n = await startRuns(
      tx,
      organisationId,
      rows.map((r) => ({ automationId, contactId: r.contact_id })),
    );
    // AUD-209: the watermark never moves back (a first sweep within a minute of
    // publishing has `bound` before the publish time). A full batch stops just
    // before its last timestamp, so rows tied on it are read again next time
    // rather than skipped; starting a run twice is refused by `startRuns`. If the
    // whole batch shares one timestamp, it moves past it so the sweep cannot stall.
    let next = bound;
    if (rows.length === SWEEP_BATCH) {
      const first = rows[0]!.at;
      const last = rows[rows.length - 1]!.at;
      next = sql`(${last}::timestamptz - case when ${first}::timestamptz = ${last}::timestamptz
                                              then interval '0' else interval '1 microsecond' end)`;
    }
    await tx.execute(sql`
      update automations set activity_watermark = greatest(coalesce(activity_watermark, ${next}), ${next})
      where organisation_id = ${organisationId} and id = ${automationId}`);
    return n;
  }
  return 0;
}
