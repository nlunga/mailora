/**
 * Automations API (brief §13, ADR-0013).
 *
 * The edited workflow (`graph`, `trigger`) is saved freely and checked when
 * published; contacts follow the published copy. Each "Send email" step has
 * its own email, a campaign of kind `automation`: editable while a draft,
 * frozen when published, and replaced by a revised copy on the next publish.
 */
import { randomBytes } from 'node:crypto';
import { assertRoomFor } from '../billing/entitlements.js';
import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  AUTOMATION_LIMITS,
  AUTOMATION_RUN_STATUSES,
  automationCreateSchema,
  automationUpdateSchema,
  campaignNameSchema,
  campaignUpdateSchema,
  EMPTY_GRAPH,
  hasPermission,
  starterDocument,
  type AutomationDetail,
  type AutomationEmail,
  type AutomationGraph,
  type AutomationRunPage,
  type AutomationRunStep,
  type AutomationSummary,
  type EmailDocument,
} from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import { campaigns, emailDesigns } from '../../db/schema/index.js';
import { QUEUES } from '../../jobs/queue.js';
import { transactionExecutor } from '../../jobs/tx-executor.js';
import { WEBHOOK_SECRET_CONTEXT } from '../../jobs/automations.js';
import { recordAudit } from '../../lib/audit.js';
import { AppError, forbidden, isUniqueViolation, notFound, parseInput } from '../../lib/errors.js';
import { clientMeta, requireAuth } from '../../lib/http.js';
import { inActiveOrganisation } from '../../lib/organisation-scope.js';
import { createSecretBox } from '../../lib/secret-box.js';
import { withDefaultBrandKit } from '../brand/routes.js';
import { insertCampaign } from '../campaigns/routes.js';
import { lockForLimit } from '../contacts/service.js';
import {
  automationEmailRows,
  automationIssues,
  loadAutomation,
  runCounts,
  stepCounts,
  toEmail,
  type AutomationRow,
} from './service.js';
import { and, eq } from 'drizzle-orm';

const idParams = z.object({ id: z.uuid() });
const emailParams = z.object({ id: z.uuid(), campaignId: z.uuid() });
const runParams = z.object({ id: z.uuid(), runId: z.coerce.number().int().positive() });
const runsQuery = z.object({
  status: z.enum(AUTOMATION_RUN_STATUSES).optional(),
  before: z.coerce.number().int().positive().optional(),
});
const emailCreateSchema = z.object({ name: campaignNameSchema.optional() });
const emailUpdateSchema = campaignUpdateSchema.pipe(
  z
    .object({
      name: z.string(),
      fromName: z.string(),
      fromEmail: z.string(),
      replyTo: z.string(),
      subject: z.string(),
      preheader: z.string(),
      trackOpens: z.boolean(),
      trackClicks: z.boolean(),
    })
    .partial()
    .strict(),
);

const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);

function summary(row: AutomationRow, counts: AutomationSummary['counts']): AutomationSummary {
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    audience: row.audience_id ? { id: row.audience_id, name: row.audience_name ?? '' } : null,
    trigger: row.trigger,
    counts,
    activatedAt: iso(row.activated_at),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

const conflict = () =>
  new AppError(
    409,
    'REVISION_CONFLICT',
    'This automation was changed elsewhere. Reload to see the latest version.',
  );

/** Emails the workflow names must be this automation's own. */
function requireOwnEmails(graph: AutomationGraph, owned: Set<string>) {
  for (const node of graph.nodes) {
    if (node.type === 'send_email' && !owned.has(node.config.campaignId)) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Choose an email of this automation.', {
        graph: ['A step names an email that does not belong to this automation'],
      });
    }
  }
}

function emailsInGraph(graph: AutomationGraph | null): Set<string> {
  return new Set(
    (graph?.nodes ?? []).flatMap((n) => (n.type === 'send_email' ? [n.config.campaignId] : [])),
  );
}

/** Draft emails no version names any more (never sent): deleted with their designs. */
async function deleteUnusedDrafts(tx: Transaction, organisationId: string, row: AutomationRow) {
  const used = new Set([...emailsInGraph(row.graph), ...emailsInGraph(row.published_graph)]);
  const drafts = (
    await tx.execute<{ id: string; design_id: string }>(sql`
      select id, design_id from campaigns
      where organisation_id = ${organisationId} and automation_id = ${row.id}
        and kind = 'automation' and status = 'draft'`)
  ).rows.filter((d) => !used.has(d.id));
  for (const d of drafts) {
    await tx.execute(
      sql`delete from campaigns where organisation_id = ${organisationId} and id = ${d.id}`,
    );
    await tx.execute(
      sql`delete from email_designs where organisation_id = ${organisationId} and id = ${d.design_id}`,
    );
  }
}

/**
 * Refuses a new email when the automation already has as many as it may have
 * steps (retired emails not counted). Returns how many it has. Holds while the
 * automation row is locked.
 */
async function requireEmailRoom(
  tx: Transaction,
  organisationId: string,
  automationId: string,
): Promise<number> {
  const [{ n } = { n: 0 }] = (
    await tx.execute<{ n: number }>(sql`
      select count(*)::int as n from campaigns
      where organisation_id = ${organisationId} and automation_id = ${automationId}
        and automation_retired_at is null`)
  ).rows;
  if (n >= AUTOMATION_LIMITS.steps) {
    throw new AppError(409, 'LIMIT_REACHED', 'This automation has as many emails as it can.');
  }
  return n;
}

export async function automationRoutes(app: FastifyInstance): Promise<void> {
  const secretBox = createSecretBox(app.config.DATA_ENCRYPTION_KEY);
  const domainPolicy = app.config.SENDING_DOMAIN_POLICY;

  const enqueueDelivery = (tx: Transaction, organisationId: string, campaignId: string) =>
    app.jobs.send(
      QUEUES.campaignDelivery.name,
      { organisationId, campaignId },
      { singletonKey: campaignId, db: transactionExecutor(tx) },
    );

  async function detail(
    tx: Transaction,
    organisationId: string,
    id: string,
  ): Promise<AutomationDetail> {
    const row = await loadAutomation(tx, organisationId, id);
    const counts = (await runCounts(tx, organisationId, [id])).get(id)!;
    const emails = (await automationEmailRows(tx, organisationId, id)).map(toEmail);
    return {
      ...summary(row, counts),
      revision: row.revision,
      reentry: row.reentry,
      graph: row.graph,
      unpublishedChanges:
        row.status !== 'draft' &&
        (JSON.stringify(row.graph) !== JSON.stringify(row.published_graph) ||
          JSON.stringify(row.trigger) !== JSON.stringify(row.published_trigger)),
      emails,
      issues: await automationIssues(tx, organisationId, row, domainPolicy),
      steps: await stepCounts(tx, organisationId, id),
      createdAt: new Date(row.created_at).toISOString(),
    };
  }

  // ---- List and create ---------------------------------------------------

  app.get('/api/automations', async (request) => {
    const auth = await requireAuth(request);
    return inActiveOrganisation(
      app.db,
      auth,
      'automations:read',
      async ({ tx, organisationId }): Promise<AutomationSummary[]> => {
        const rows = (
          await tx.execute<AutomationRow>(sql`
            select a.id, a.name, a.status, a.audience_id, au.name as audience_name, a.trigger,
                   a.activated_at, a.updated_at
            from automations a
            left join audiences au on au.organisation_id = a.organisation_id and au.id = a.audience_id
            where a.organisation_id = ${organisationId}
            order by a.updated_at desc`)
        ).rows;
        const counts = await runCounts(
          tx,
          organisationId,
          rows.map((r) => r.id),
        );
        return rows.map((r) => summary(r, counts.get(r.id)!));
      },
    );
  });

  app.post('/api/automations', async (request, reply) => {
    const auth = await requireAuth(request);
    const input = parseInput(automationCreateSchema, request.body);
    const id = await inActiveOrganisation(
      app.db,
      auth,
      'automations:write',
      async ({ tx, organisationId }) => {
        await lockForLimit(tx, organisationId, 'automations');
        const [{ n } = { n: 0 }] = (
          await tx.execute<{ n: number }>(
            sql`select count(*)::int as n from automations where organisation_id = ${organisationId}`,
          )
        ).rows;
        if (n >= AUTOMATION_LIMITS.automations) {
          throw new AppError(
            409,
            'LIMIT_REACHED',
            `An organisation can have at most ${AUTOMATION_LIMITS.automations} automations.`,
          );
        }
        await assertRoomFor(tx, organisationId, 'automations');
        const [audience] = (
          await tx.execute<{ id: string }>(sql`
            select id from audiences where organisation_id = ${organisationId} and id = ${input.audienceId}`)
        ).rows;
        if (!audience) {
          throw new AppError(400, 'VALIDATION_FAILED', 'Choose an audience.', {
            audienceId: ['Audience not found'],
          });
        }
        const [created] = (
          await tx.execute<{ id: string }>(sql`
            insert into automations
              (organisation_id, name, audience_id, trigger, graph, created_by_user_id, updated_by_user_id)
            values (${organisationId}, ${input.name}, ${input.audienceId},
                    ${JSON.stringify(input.trigger)}::jsonb, ${JSON.stringify(EMPTY_GRAPH)}::jsonb,
                    ${auth.user.id}, ${auth.user.id})
            returning id`)
        ).rows;
        await recordAudit(tx, {
          organisationId,
          actorUserId: auth.user.id,
          action: 'automation.created',
          targetType: 'automation',
          targetId: created!.id,
          metadata: { trigger: input.trigger.type },
          ipAddress: clientMeta(request).ipAddress,
        });
        return created!.id;
      },
    );
    reply.code(201);
    return { id };
  });

  // ---- One automation ----------------------------------------------------

  app.get('/api/automations/:id', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    return inActiveOrganisation(app.db, auth, 'automations:read', ({ tx, organisationId }) =>
      detail(tx, organisationId, id),
    );
  });

  app.patch('/api/automations/:id', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const input = parseInput(automationUpdateSchema, request.body);
    return inActiveOrganisation(
      app.db,
      auth,
      'automations:write',
      async ({ tx, organisationId }) => {
        const row = await loadAutomation(tx, organisationId, id, { lock: true });
        if (row.revision !== input.revision) throw conflict();
        if (input.audienceId !== undefined && input.audienceId !== row.audience_id) {
          // Contacts in progress belong to the audience they entered from.
          if (row.status !== 'draft') {
            throw new AppError(
              409,
              'AUTOMATION_LIVE',
              'The audience cannot change once the automation has been published. Create a new automation instead.',
            );
          }
          const [audience] = (
            await tx.execute<{ id: string }>(sql`
              select id from audiences where organisation_id = ${organisationId} and id = ${input.audienceId}`)
          ).rows;
          if (!audience) {
            throw new AppError(400, 'VALIDATION_FAILED', 'Choose an audience.', {
              audienceId: ['Audience not found'],
            });
          }
        }
        if (input.graph) {
          const owned = new Set(
            (
              await tx.execute<{ id: string }>(sql`
                select id from campaigns
                where organisation_id = ${organisationId} and automation_id = ${id}
                  and kind = 'automation' and automation_retired_at is null`)
            ).rows.map((r) => r.id),
          );
          requireOwnEmails(input.graph, owned);
        }
        const next: AutomationRow = {
          ...row,
          name: input.name ?? row.name,
          audience_id: input.audienceId ?? row.audience_id,
          trigger: input.trigger ?? row.trigger,
          reentry: input.reentry ?? row.reentry,
          graph: input.graph ?? row.graph,
        };
        const [saved] = (
          await tx.execute<{ revision: number }>(sql`
            update automations
            set name = ${next.name}, audience_id = ${next.audience_id},
                trigger = ${JSON.stringify(next.trigger)}::jsonb, reentry = ${next.reentry},
                graph = ${JSON.stringify(next.graph)}::jsonb, revision = revision + 1,
                updated_at = now(), updated_by_user_id = ${auth.user.id}
            where organisation_id = ${organisationId} and id = ${id}
            returning revision`)
        ).rows;
        // Emails of the automation's audience follow it while it is a draft.
        if (input.audienceId !== undefined) {
          await tx.execute(sql`
            update campaigns set audience_id = ${next.audience_id}
            where organisation_id = ${organisationId} and automation_id = ${id} and status = 'draft'`);
        }
        await deleteUnusedDrafts(tx, organisationId, next);
        return { revision: saved!.revision };
      },
    );
  });

  app.delete('/api/automations/:id', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    await inActiveOrganisation(
      app.db,
      auth,
      'automations:write',
      async ({ tx, organisationId }) => {
        const row = await loadAutomation(tx, organisationId, id, { lock: true });
        if (row.status === 'active') {
          throw new AppError(409, 'AUTOMATION_LIVE', 'Pause the automation before deleting it.');
        }
        // Emails never sent go with it; sent ones are kept as send records
        // (reports and unsubscribe links still need them), and stop sending.
        const emails = (
          await tx.execute<{ id: string; design_id: string; sent: boolean }>(sql`
          select c.id, c.design_id,
                 exists (select 1 from campaign_recipients r where r.campaign_id = c.id) as sent
          from campaigns c
          where c.organisation_id = ${organisationId} and c.automation_id = ${id} and c.kind = 'automation'`)
        ).rows;
        for (const e of emails) {
          if (e.sent) {
            await tx.execute(sql`
            update campaigns
            set status = case when status in ('sending', 'paused', 'queued') then 'cancelled'::campaign_status else status end,
                cancelled_at = case when status in ('sending', 'paused', 'queued') then now() else cancelled_at end,
                automation_retired_at = coalesce(automation_retired_at, now()), updated_at = now()
            where organisation_id = ${organisationId} and id = ${e.id}`);
          } else {
            await tx.execute(
              sql`delete from campaigns where organisation_id = ${organisationId} and id = ${e.id}`,
            );
            await tx.execute(
              sql`delete from email_designs where organisation_id = ${organisationId} and id = ${e.design_id}`,
            );
          }
        }
        await tx.execute(
          sql`delete from automations where organisation_id = ${organisationId} and id = ${id}`,
        );
        await recordAudit(tx, {
          organisationId,
          actorUserId: auth.user.id,
          action: 'automation.deleted',
          targetType: 'automation',
          targetId: id,
          metadata: { name: row.name },
          ipAddress: clientMeta(request).ipAddress,
        });
      },
    );
    reply.code(204);
  });

  // ---- Publishing --------------------------------------------------------

  app.post('/api/automations/:id/publish', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    return inActiveOrganisation(
      app.db,
      auth,
      'automations:write',
      async ({ tx, organisationId, role }) => {
        // Publishing sends email to real contacts.
        if (!hasPermission(role, 'campaigns:send')) throw forbidden();
        const row = await loadAutomation(tx, organisationId, id, { lock: true });
        // Lock the emails (and their designs, design first as everywhere) so
        // none changes while it is frozen.
        const emails = (
          await tx.execute<{ id: string; design_id: string; status: string }>(sql`
            select c.id, c.design_id, c.status from campaigns c
            where c.organisation_id = ${organisationId} and c.automation_id = ${id}
              and c.kind = 'automation' and c.automation_retired_at is null
            order by c.id`)
        ).rows;
        for (const e of emails) {
          await tx.execute(sql`
            select 1 from email_designs where organisation_id = ${organisationId} and id = ${e.design_id} for update`);
        }
        await tx.execute(sql`
          select 1 from campaigns where organisation_id = ${organisationId} and automation_id = ${id} for update`);
        const issues = await automationIssues(tx, organisationId, row, domainPolicy);
        const errors = issues.filter((i) => i.severity === 'error');
        if (errors.length > 0) {
          throw new AppError(
            400,
            'AUTOMATION_NOT_READY',
            'Fix the problems shown before publishing.',
            {
              issues: errors.map((i) => i.message),
            },
          );
        }
        const used = emailsInGraph(row.graph);
        for (const e of emails) {
          if (used.has(e.id) && e.status === 'draft') {
            // Frozen as campaigns are when queued: the copy contacts receive.
            await tx.execute(sql`
              update campaigns c
              set status = 'sending', sent_document = d.document, audience_id = ${row.audience_id},
                  queued_at = now(), started_at = now(), updated_at = now(),
                  updated_by_user_id = ${auth.user.id}
              from email_designs d
              where c.organisation_id = ${organisationId} and c.id = ${e.id}
                and d.organisation_id = c.organisation_id and d.id = c.design_id`);
          } else if (used.has(e.id) && e.status === 'paused') {
            // Paused by delivery (a sending domain problem): publishing resumes it.
            await tx.execute(sql`
              update campaigns set status = 'sending', paused_at = null, pause_reason = null, pause_cause = null,
                  updated_at = now()
              where organisation_id = ${organisationId} and id = ${e.id}`);
            await enqueueDelivery(tx, organisationId, e.id);
          } else if (!used.has(e.id) && e.status !== 'draft') {
            // Replaced: it finishes what it has queued, then completes.
            await tx.execute(sql`
              update campaigns set automation_retired_at = now(), updated_at = now()
              where organisation_id = ${organisationId} and id = ${e.id}`);
            if (e.status === 'sending') await enqueueDelivery(tx, organisationId, e.id);
          }
        }
        const triggerChanged =
          JSON.stringify(row.trigger) !== JSON.stringify(row.published_trigger);
        // Campaign activity counts from now when the trigger changes or the
        // automation was not running (draft or paused), never from the past (AUD-209).
        const restartActivity = triggerChanged || row.status !== 'active';
        const secret = row.webhook_secret_enc
          ? row.webhook_secret_enc
          : secretBox.seal(randomBytes(32).toString('hex'), WEBHOOK_SECRET_CONTEXT(id));
        await tx.execute(sql`
          update automations
          set status = 'active', published_graph = graph, published_trigger = trigger,
              activated_at = coalesce(activated_at, now()),
              activity_watermark = case when ${restartActivity} then now() else activity_watermark end,
              date_swept_on = case when ${triggerChanged} then null else date_swept_on end,
              webhook_secret_enc = ${secret}, updated_at = now(), updated_by_user_id = ${auth.user.id}
          where organisation_id = ${organisationId} and id = ${id}`);
        await deleteUnusedDrafts(tx, organisationId, { ...row, published_graph: row.graph });
        await recordAudit(tx, {
          organisationId,
          actorUserId: auth.user.id,
          action: 'automation.published',
          targetType: 'automation',
          targetId: id,
          metadata: { steps: row.graph.nodes.length, trigger: row.trigger.type },
          ipAddress: clientMeta(request).ipAddress,
        });
        return detail(tx, organisationId, id);
      },
    );
  });

  for (const [action, from, to] of [
    ['pause', 'active', 'paused'],
    ['resume', 'paused', 'active'],
  ] as const) {
    app.post(`/api/automations/:id/${action}`, async (request) => {
      const auth = await requireAuth(request);
      const { id } = parseInput(idParams, request.params);
      return inActiveOrganisation(
        app.db,
        auth,
        'automations:write',
        async ({ tx, organisationId, role }) => {
          if (action === 'resume' && !hasPermission(role, 'campaigns:send')) throw forbidden();
          const row = await loadAutomation(tx, organisationId, id, { lock: true });
          if (row.status !== from) {
            throw new AppError(
              409,
              'AUTOMATION_STATE',
              action === 'pause'
                ? 'Only an active automation can be paused.'
                : 'Only a paused automation can be resumed.',
            );
          }
          // Resuming: campaign activity during the pause does not enrol (AUD-209),
          // as contact events during it did not.
          await tx.execute(sql`
            update automations set status = ${to}, updated_at = now(), updated_by_user_id = ${auth.user.id},
                   activity_watermark = case when ${action === 'resume'} then now() else activity_watermark end
            where organisation_id = ${organisationId} and id = ${id}`);
          await recordAudit(tx, {
            organisationId,
            actorUserId: auth.user.id,
            action: `automation.${action === 'pause' ? 'paused' : 'resumed'}`,
            targetType: 'automation',
            targetId: id,
            ipAddress: clientMeta(request).ipAddress,
          });
          return detail(tx, organisationId, id);
        },
      );
    });
  }

  // ---- Emails --------------------------------------------------------------

  app.post('/api/automations/:id/emails', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const input = parseInput(emailCreateSchema, request.body ?? {});
    const email = await inActiveOrganisation(
      app.db,
      auth,
      'automations:write',
      async ({ tx, organisationId }): Promise<AutomationEmail> => {
        const row = await loadAutomation(tx, organisationId, id, { lock: true });
        const n = await requireEmailRoom(tx, organisationId, id);
        const document = await withDefaultBrandKit(tx, organisationId, starterDocument());
        const campaignId = await insertCampaign(
          tx,
          organisationId,
          auth.user.id,
          {
            name: (input.name ?? `${row.name}: email ${n + 1}`).slice(0, 120),
            kind: 'automation',
            automationId: id,
            audienceId: row.audience_id,
          },
          document,
        );
        const [created] = (await automationEmailRows(tx, organisationId, id)).filter(
          (e) => e.id === campaignId,
        );
        return toEmail(created!);
      },
    );
    reply.code(201);
    return email;
  });

  app.patch('/api/automations/:id/emails/:campaignId', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id, campaignId } = parseInput(emailParams, request.params);
    const input = parseInput(emailUpdateSchema, request.body);
    await inActiveOrganisation(
      app.db,
      auth,
      'automations:write',
      async ({ tx, organisationId }) => {
        const [email] = (
          await tx.execute<{ status: string; design_id: string }>(sql`
          select status, design_id from campaigns
          where organisation_id = ${organisationId} and id = ${campaignId}
            and automation_id = ${id} and kind = 'automation'
          for update`)
        ).rows;
        if (!email) throw notFound('Email not found.');
        if (email.status !== 'draft') {
          throw new AppError(
            409,
            'CAMPAIGN_LOCKED',
            'This email is live. Edit a copy, which replaces it when you publish.',
          );
        }
        const { preheader, ...settings } = input;
        if (Object.keys(settings).length > 0) {
          await tx
            .update(campaigns)
            .set({ ...settings, updatedAt: new Date(), updatedByUserId: auth.user.id })
            .where(and(eq(campaigns.organisationId, organisationId), eq(campaigns.id, campaignId)));
        }
        if (preheader !== undefined) {
          // The document is the one source of the preview text.
          const [design] = await tx
            .select({ document: emailDesigns.document })
            .from(emailDesigns)
            .where(
              and(
                eq(emailDesigns.organisationId, organisationId),
                eq(emailDesigns.id, email.design_id),
              ),
            )
            .for('update');
          const document: EmailDocument = {
            ...design!.document,
            settings: { ...design!.document.settings, preheader },
          };
          await tx
            .update(emailDesigns)
            .set({ document, revision: sql`${emailDesigns.revision} + 1`, updatedAt: new Date() })
            .where(
              and(
                eq(emailDesigns.organisationId, organisationId),
                eq(emailDesigns.id, email.design_id),
              ),
            );
        }
      },
    );
    reply.code(204);
  });

  /**
   * Edit a live email: a draft copy replaces it in the edited workflow. On
   * publish the copy goes live and the old one finishes and completes (its
   * links and figures stay as they were).
   */
  app.post('/api/automations/:id/emails/:campaignId/revise', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id, campaignId } = parseInput(emailParams, request.params);
    const email = await inActiveOrganisation(
      app.db,
      auth,
      'automations:write',
      async ({ tx, organisationId }): Promise<AutomationEmail> => {
        const row = await loadAutomation(tx, organisationId, id, { lock: true });
        const [source] = await tx
          .select({ campaign: campaigns, document: emailDesigns.document })
          .from(campaigns)
          .innerJoin(
            emailDesigns,
            and(
              eq(emailDesigns.organisationId, organisationId),
              eq(emailDesigns.id, campaigns.designId),
            ),
          )
          .where(
            and(
              eq(campaigns.organisationId, organisationId),
              eq(campaigns.id, campaignId),
              eq(campaigns.automationId, id),
            ),
          );
        if (!source || source.campaign.automationRetiredAt) throw notFound('Email not found.');
        if (source.campaign.status === 'draft') {
          throw new AppError(409, 'NOT_LIVE', 'This email is still a draft: edit it directly.');
        }
        // Only an email the draft still sends can be revised: once a copy has
        // replaced it, revising it again would only pile up drafts (AUD-210).
        const named = row.graph.nodes.some(
          (n) => n.type === 'send_email' && n.config.campaignId === campaignId,
        );
        if (!named) {
          throw new AppError(
            409,
            'ALREADY_REVISED',
            'This email has already been replaced in the draft: edit the new copy.',
          );
        }
        await requireEmailRoom(tx, organisationId, id);
        const c = source.campaign;
        const copyId = await insertCampaign(
          tx,
          organisationId,
          auth.user.id,
          {
            name: c.name,
            kind: 'automation',
            automationId: id,
            audienceId: row.audience_id,
            fromName: c.fromName,
            fromEmail: c.fromEmail,
            replyTo: c.replyTo,
            subject: c.subject,
            trackOpens: c.trackOpens,
            trackClicks: c.trackClicks,
          },
          c.sentDocument ?? source.document,
        );
        const graph: AutomationGraph = {
          ...row.graph,
          nodes: row.graph.nodes.map((n) =>
            n.type === 'send_email' && n.config.campaignId === campaignId
              ? { ...n, config: { campaignId: copyId } }
              : n,
          ),
        };
        await tx.execute(sql`
          update automations
          set graph = ${JSON.stringify(graph)}::jsonb, revision = revision + 1, updated_at = now(),
              updated_by_user_id = ${auth.user.id}
          where organisation_id = ${organisationId} and id = ${id}`);
        const [created] = (await automationEmailRows(tx, organisationId, id)).filter(
          (e) => e.id === copyId,
        );
        return toEmail(created!);
      },
    );
    reply.code(201);
    return email;
  });

  // ---- Runs (execution history) -----------------------------------------

  app.get('/api/automations/:id/runs', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const query = parseInput(runsQuery, request.query);
    return inActiveOrganisation(
      app.db,
      auth,
      'automations:read',
      async ({ tx, organisationId, role }): Promise<AutomationRunPage> => {
        // Rows name contacts.
        if (!hasPermission(role, 'contacts:read')) throw forbidden();
        await loadAutomation(tx, organisationId, id);
        const limit = AUTOMATION_LIMITS.runsPageSize;
        const rows = (
          await tx.execute<{
            id: string;
            contact_id: string;
            email: string | null;
            first_name: string | null;
            last_name: string | null;
            status: AutomationRunPage['runs'][number]['status'];
            node_id: string | null;
            wake_at: Date | null;
            entered_at: Date;
            finished_at: Date | null;
            reason: string | null;
            attempts: number;
          }>(sql`
            select r.id, r.contact_id, c.email, c.first_name, c.last_name, r.status, r.node_id,
                   r.wake_at, r.entered_at, r.finished_at, r.reason, r.attempts
            from automation_runs r
            left join contacts c on c.organisation_id = r.organisation_id and c.id = r.contact_id
            where r.organisation_id = ${organisationId} and r.automation_id = ${id}
              ${query.status ? sql`and r.status = ${query.status}` : sql``}
              ${query.before ? sql`and r.id < ${query.before}` : sql``}
            order by r.id desc
            limit ${limit + 1}`)
        ).rows;
        const page = rows.slice(0, limit);
        return {
          runs: page.map((r) => ({
            id: Number(r.id),
            contact: r.email
              ? {
                  id: r.contact_id,
                  email: r.email,
                  name: [r.first_name, r.last_name].filter(Boolean).join(' '),
                }
              : null,
            status: r.status,
            nodeId: r.node_id,
            wakeAt: iso(r.wake_at),
            enteredAt: new Date(r.entered_at).toISOString(),
            finishedAt: iso(r.finished_at),
            reason: r.reason,
            attempts: r.attempts,
          })),
          next: rows.length > limit ? Number(page[page.length - 1]!.id) : null,
        };
      },
    );
  });

  app.get('/api/automations/:id/runs/:runId/steps', async (request) => {
    const auth = await requireAuth(request);
    const { id, runId } = parseInput(runParams, request.params);
    return inActiveOrganisation(
      app.db,
      auth,
      'automations:read',
      async ({ tx, organisationId, role }): Promise<AutomationRunStep[]> => {
        if (!hasPermission(role, 'contacts:read')) throw forbidden();
        const [run] = (
          await tx.execute<{ id: string }>(sql`
            select id from automation_runs
            where organisation_id = ${organisationId} and automation_id = ${id} and id = ${runId}`)
        ).rows;
        if (!run) throw notFound('Run not found.');
        const rows = (
          await tx.execute<{
            node_id: string;
            node_type: AutomationRunStep['nodeType'];
            outcome: AutomationRunStep['outcome'];
            detail: string | null;
            occurred_at: Date;
          }>(sql`
            select node_id, node_type, outcome, detail, occurred_at from automation_run_steps
            where organisation_id = ${organisationId} and run_id = ${runId}
            order by id
            limit 500`)
        ).rows;
        return rows.map((r) => ({
          nodeId: r.node_id,
          nodeType: r.node_type,
          outcome: r.outcome,
          detail: r.detail,
          at: new Date(r.occurred_at).toISOString(),
        }));
      },
    );
  });

  /** Try a failed run again from the step that failed; or stop a run in progress. */
  for (const action of ['retry', 'cancel'] as const) {
    app.post(`/api/automations/:id/runs/:runId/${action}`, async (request, reply) => {
      const auth = await requireAuth(request);
      const { id, runId } = parseInput(runParams, request.params);
      await inActiveOrganisation(
        app.db,
        auth,
        'automations:write',
        async ({ tx, organisationId }) => {
          const [run] = (
            await tx.execute<{ status: string; node_id: string | null; contact_id: string }>(sql`
            select status, node_id, contact_id from automation_runs
            where organisation_id = ${organisationId} and automation_id = ${id} and id = ${runId}
            for update`)
          ).rows;
          if (!run) throw notFound('Run not found.');
          if (action === 'retry') {
            if (run.status !== 'failed' || !run.node_id) {
              throw new AppError(409, 'RUN_STATE', 'Only a failed run can be tried again.');
            }
            const [live] = (
              await tx.execute<{ id: string }>(sql`
              select id from automation_runs
              where organisation_id = ${organisationId} and automation_id = ${id}
                and contact_id = ${run.contact_id} and status in ('active', 'waiting')`)
            ).rows;
            if (live) {
              throw new AppError(
                409,
                'RUN_STATE',
                'This contact is already in the automation again.',
              );
            }
            // A new entry can start between the check above and this update (the
            // contact re-subscribed, say): the live-run index then refuses it (AUD-215).
            try {
              await tx.execute(sql`
              update automation_runs
              set status = 'active', attempts = 0, wake_at = now(), finished_at = null, reason = null
              where organisation_id = ${organisationId} and id = ${runId}`);
            } catch (err) {
              if (isUniqueViolation(err, 'automation_runs_live_key')) {
                throw new AppError(
                  409,
                  'RUN_STATE',
                  'This contact is already in the automation again.',
                );
              }
              throw err;
            }
          } else {
            if (run.status !== 'active' && run.status !== 'waiting') {
              throw new AppError(409, 'RUN_STATE', 'This run has already finished.');
            }
            await tx.execute(sql`
            update automation_runs
            set status = 'cancelled', wake_at = null, finished_at = now(),
                reason = 'Stopped by a team member.'
            where organisation_id = ${organisationId} and id = ${runId}`);
          }
          await recordAudit(tx, {
            organisationId,
            actorUserId: auth.user.id,
            action: action === 'retry' ? 'automation.run_retried' : 'automation.run_cancelled',
            targetType: 'automation',
            targetId: id,
            metadata: { runId },
            ipAddress: clientMeta(request).ipAddress,
          });
        },
      );
      reply.code(204);
    });
  }

  // ---- Webhook signing secret ---------------------------------------------

  /** Shown to editors so receivers can check signatures; rotating invalidates the old one. */
  app.get('/api/automations/:id/webhook-secret', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    return inActiveOrganisation(
      app.db,
      auth,
      'automations:write',
      async ({ tx, organisationId }) => {
        const row = await loadAutomation(tx, organisationId, id, { lock: true });
        let sealed = row.webhook_secret_enc;
        if (!sealed) {
          sealed = secretBox.seal(randomBytes(32).toString('hex'), WEBHOOK_SECRET_CONTEXT(id));
          await tx.execute(sql`
          update automations set webhook_secret_enc = ${sealed}
          where organisation_id = ${organisationId} and id = ${id}`);
        }
        return { secret: secretBox.open(sealed, WEBHOOK_SECRET_CONTEXT(id)) };
      },
    );
  });

  app.post('/api/automations/:id/webhook-secret/rotate', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    return inActiveOrganisation(
      app.db,
      auth,
      'automations:write',
      async ({ tx, organisationId }) => {
        await loadAutomation(tx, organisationId, id, { lock: true });
        const secret = randomBytes(32).toString('hex');
        await tx.execute(sql`
        update automations set webhook_secret_enc = ${secretBox.seal(secret, WEBHOOK_SECRET_CONTEXT(id))}
        where organisation_id = ${organisationId} and id = ${id}`);
        await recordAudit(tx, {
          organisationId,
          actorUserId: auth.user.id,
          action: 'automation.webhook_secret_rotated',
          targetType: 'automation',
          targetId: id,
          ipAddress: clientMeta(request).ipAddress,
        });
        return { secret };
      },
    );
  });
}
