/**
 * Campaigns (ADR-0009): create, edit, check, test, schedule, unschedule,
 * cancel, duplicate, archive and delete. Sending happens asynchronously: a
 * scheduled campaign is queued by the worker at its time (recipients frozen),
 * then delivered by the delivery job (ADR-0010), which can be paused,
 * resumed or cancelled here.
 *
 * Lock order, everywhere: the campaign's email (design row), then the campaign.
 */
import { wakeDelivery as wakeCampaignDelivery } from '../../jobs/wake.js';
import type { FastifyInstance } from 'fastify';
import { and, count, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  abWinnerSchema,
  isCampaignChangeable,
  type CampaignKind,
  CAMPAIGN_LIMITS,
  campaignCreateSchema,
  campaignListQuerySchema,
  campaignScheduleSchema,
  campaignTestSchema,
  campaignUpdateSchema,
  DELIVERY_LIMITS,
  hasPermission,
  isCampaignArchivable,
  isCampaignCancellable,
  isCampaignDeletable,
  isCampaignEditable,
  isCampaignPausable,
  isCampaignResumable,
  recipientLogQuerySchema,
  starterDocument,
  type CampaignCheck,
  type CampaignDelivery,
  type CampaignDetail,
  type CampaignRecipientPage,
  type CampaignStatus,
  type CampaignSummary,
  type CampaignTestSent,
  type EmailDocument,
  DEFAULT_RSS_SETTINGS,
  nextRssSlot,
  withRssBlock,
  type CampaignRss,
  type RssSettings,
} from '@mailora/shared';
import { socialIconBaseUrl } from '../../config.js';
import type { Transaction } from '../../db/client.js';
import {
  audiences,
  campaignContents,
  campaignRecipients,
  campaigns,
  campaignTestSends,
  contacts,
  emailDesigns,
  memberships,
  segments,
  users,
} from '../../db/schema/index.js';
import { QUEUES, type CampaignDispatchJob, type CampaignTestEmailJob } from '../../jobs/queue.js';
import { transactionExecutor } from '../../jobs/tx-executor.js';
import { recordAudit } from '../../lib/audit.js';
import { AppError, forbidden, notFound, parseInput } from '../../lib/errors.js';
import { clientMeta, requireAuth } from '../../lib/http.js';
import { inActiveOrganisation } from '../../lib/organisation-scope.js';
import { withDefaultBrandKit } from '../brand/routes.js';
import { lockForLimit } from '../contacts/service.js';
import { snapshotIfDue } from '../designs/service.js';
import { renderAsUser } from '../email/routes.js';
import { LIBRARY } from '../templates/library.js';
import { abResults, chooseAbWinner } from './ab.js';
import { checkCampaign, organisationMergeTags } from './check.js';

const idParams = z.object({ id: z.uuid() });

/** Designs hold names of at most 80 characters; a campaign's email takes the campaign's name. */
const designName = (name: string) => name.slice(0, 80);

const summaryColumns = {
  id: campaigns.id,
  name: campaigns.name,
  kind: campaigns.kind,
  status: campaigns.status,
  subject: campaigns.subject,
  audienceId: audiences.id,
  audienceName: audiences.name,
  recipientCount: campaigns.recipientCount,
  scheduledAt: campaigns.scheduledAt,
  queuedAt: campaigns.queuedAt,
  completedAt: campaigns.completedAt,
  archivedAt: campaigns.archivedAt,
  updatedAt: campaigns.updatedAt,
  updatedById: users.id,
  updatedByName: users.name,
};

type SummaryRow = {
  id: string;
  name: string;
  kind: 'regular' | 'automation' | 'transactional' | 'rss';
  status: CampaignStatus;
  subject: string;
  audienceId: string | null;
  audienceName: string | null;
  recipientCount: number | null;
  scheduledAt: Date | null;
  queuedAt: Date | null;
  completedAt: Date | null;
  archivedAt: Date | null;
  updatedAt: Date;
  updatedById: string | null;
  updatedByName: string | null;
};

const iso = (d: Date | null) => (d ? d.toISOString() : null);

function summary(row: SummaryRow): CampaignSummary {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    status: row.status,
    subject: row.subject,
    audience:
      row.audienceId && row.audienceName !== null
        ? { id: row.audienceId, name: row.audienceName }
        : null,
    recipientCount: row.recipientCount,
    scheduledAt: iso(row.scheduledAt),
    queuedAt: iso(row.queuedAt),
    completedAt: iso(row.completedAt),
    archivedAt: iso(row.archivedAt),
    updatedAt: row.updatedAt.toISOString(),
    updatedBy:
      row.updatedById && row.updatedByName !== null
        ? { id: row.updatedById, name: row.updatedByName }
        : null,
  };
}

/** The kinds people manage here; an RSS campaign's issues are regular campaigns. */
const MANAGED_KINDS = ['regular', 'transactional', 'rss'] as const;

/**
 * A campaign of this organisation: a regular campaign, a transactional email
 * (ADR-0028) or an RSS campaign (ADR-0029). Automation emails (ADR-0013) are
 * campaigns of kind `automation`, managed from their automation: not found here.
 */
const regularCampaign = (organisationId: string, id: string) =>
  and(
    eq(campaigns.organisationId, organisationId),
    eq(campaigns.id, id),
    inArray(campaigns.kind, [...MANAGED_KINDS]),
  );

/** Either kind: test sends work for automation emails too (ADR-0013). */
const anyCampaign = (organisationId: string, id: string) =>
  and(eq(campaigns.organisationId, organisationId), eq(campaigns.id, id));

const audienceJoin = (organisationId: string) =>
  and(eq(audiences.organisationId, organisationId), eq(audiences.id, campaigns.audienceId));

/**
 * The campaign and its email, both locked (email first). 404 when the
 * campaign is not in this organisation.
 */
async function lockCampaign(tx: Transaction, organisationId: string, id: string) {
  const where = regularCampaign(organisationId, id);
  const [ref] = await tx.select({ designId: campaigns.designId }).from(campaigns).where(where);
  if (!ref) throw notFound('Campaign not found.');
  const [design] = await tx
    .select({ document: emailDesigns.document, revision: emailDesigns.revision })
    .from(emailDesigns)
    .where(and(eq(emailDesigns.organisationId, organisationId), eq(emailDesigns.id, ref.designId)))
    .for('update');
  const [campaign] = await tx.select().from(campaigns).where(where).for('update');
  if (!campaign || !design) throw notFound('Campaign not found.');
  return { campaign, design };
}

function notEditable(status: CampaignStatus, kind: CampaignKind = 'regular'): AppError {
  return new AppError(
    409,
    'CAMPAIGN_LOCKED',
    kind === 'transactional' && status === 'sending'
      ? 'This transactional email is live. Pause it to make changes; requests wait meanwhile.'
      : kind === 'rss' && status === 'sending'
        ? 'This RSS campaign is active. Pause it to make changes; new posts wait meanwhile.'
        : (kind === 'transactional' || kind === 'rss') && status === 'paused'
          ? 'Mailora paused this email and resumes it by itself, so it cannot be changed now. Resume it, then pause it to make changes.'
          : status === 'scheduled'
            ? 'This campaign is scheduled. Unschedule it to make changes.'
            : 'This campaign can no longer be changed.',
  );
}

/** Settings that belong to one kind only (ADR-0028). */
function requireSettingsForKind(
  kind: CampaignKind,
  input: z.output<typeof campaignUpdateSchema>,
): void {
  const notHere =
    kind === 'transactional'
      ? ([
          'audienceId',
          'segmentId',
          'excludeAudienceIds',
          'excludeSegmentIds',
          'abTest',
          'rss',
        ] as const)
      : kind === 'rss'
        ? (['dataFields', 'abTest'] as const)
        : (['dataFields', 'rss'] as const);
  const sent = notHere.filter(
    (k) => input[k] !== undefined && !(k === 'abTest' && input[k] === null),
  );
  if (sent.length > 0) {
    throw new AppError(
      400,
      'VALIDATION_FAILED',
      kind === 'transactional'
        ? 'A transactional email goes to whoever it is sent to: it has no audience, A/B test or feed.'
        : kind === 'rss'
          ? 'An RSS campaign sends each issue to its audience: it has no data fields or A/B test.'
          : sent.includes('rss')
            ? 'A feed belongs to RSS campaigns.'
            : 'Data fields belong to transactional emails.',
      Object.fromEntries(sent.map((k) => [k, ['Not for this kind of email']])),
    );
  }
}

function wrongStatus(message: string): AppError {
  return new AppError(409, 'CAMPAIGN_STATUS', message);
}

/** Ids chosen in settings must exist in this organisation. */
async function requireOwnIds(
  tx: Transaction,
  organisationId: string,
  input: z.output<typeof campaignUpdateSchema>,
) {
  const fieldErrors: Record<string, string[]> = {};
  const audienceIds = [
    ...(input.audienceId ? [input.audienceId] : []),
    ...(input.excludeAudienceIds ?? []),
  ];
  if (audienceIds.length > 0) {
    const found = new Set(
      (
        await tx
          .select({ id: audiences.id })
          .from(audiences)
          .where(
            and(eq(audiences.organisationId, organisationId), inArray(audiences.id, audienceIds)),
          )
      ).map((r) => r.id),
    );
    if (input.audienceId && !found.has(input.audienceId))
      fieldErrors.audienceId = ['Audience not found'];
    if (input.excludeAudienceIds?.some((id) => !found.has(id))) {
      fieldErrors.excludeAudienceIds = ['Audience not found'];
    }
    if (input.audienceId && input.excludeAudienceIds?.includes(input.audienceId)) {
      fieldErrors.excludeAudienceIds = ['The audience being sent to cannot also be excluded'];
    }
  }
  const segmentIds = [
    ...(input.segmentId ? [input.segmentId] : []),
    ...(input.excludeSegmentIds ?? []),
  ];
  if (segmentIds.length > 0) {
    const found = new Set(
      (
        await tx
          .select({ id: segments.id })
          .from(segments)
          .where(and(eq(segments.organisationId, organisationId), inArray(segments.id, segmentIds)))
      ).map((r) => r.id),
    );
    if (input.segmentId && !found.has(input.segmentId))
      fieldErrors.segmentId = ['Segment not found'];
    if (input.excludeSegmentIds?.some((id) => !found.has(id))) {
      fieldErrors.excludeSegmentIds = ['Segment not found'];
    }
  }
  if (Object.keys(fieldErrors).length > 0) {
    throw new AppError(400, 'VALIDATION_FAILED', 'Choose items in this organisation.', fieldErrors);
  }
}

async function requireCampaignRoom(tx: Transaction, organisationId: string) {
  await lockForLimit(tx, organisationId, 'campaigns');
  const [existing] = await tx
    .select({ n: count() })
    .from(campaigns)
    .where(
      and(
        eq(campaigns.organisationId, organisationId),
        inArray(campaigns.kind, [...MANAGED_KINDS]),
      ),
    );
  if ((existing?.n ?? 0) >= CAMPAIGN_LIMITS.campaigns) {
    throw new AppError(
      409,
      'LIMIT_REACHED',
      `An organisation can have at most ${CAMPAIGN_LIMITS.campaigns} campaigns. Delete old drafts first.`,
    );
  }
}

/** Create the campaign's own email and the campaign. */
export async function insertCampaign(
  tx: Transaction,
  organisationId: string,
  userId: string,
  values: Omit<typeof campaigns.$inferInsert, 'organisationId' | 'designId'> & { name: string },
  document: EmailDocument,
) {
  const [design] = await tx
    .insert(emailDesigns)
    .values({
      organisationId,
      kind: 'campaign',
      name: designName(values.name),
      document,
      createdByUserId: userId,
      updatedByUserId: userId,
    })
    .returning({ id: emailDesigns.id });
  await snapshotIfDue(tx, organisationId, design!.id, 1, document, userId);
  const [row] = await tx
    .insert(campaigns)
    .values({
      ...values,
      organisationId,
      designId: design!.id,
      createdByUserId: userId,
      updatedByUserId: userId,
    })
    .returning({ id: campaigns.id });
  return row!.id;
}

/** An RSS campaign's state and latest issues (ADR-0029). */
async function rssState(
  tx: Transaction,
  organisationId: string,
  row: {
    id: string;
    rss: RssSettings | null;
    rssNextCheckAt: Date | null;
    rssLastCheckedAt: Date | null;
    rssLastError: string | null;
  },
): Promise<CampaignRss> {
  const ofParent = and(
    eq(campaigns.organisationId, organisationId),
    eq(campaigns.rssParentId, row.id),
  );
  const issues = await tx
    .select(summaryColumns)
    .from(campaigns)
    .leftJoin(audiences, audienceJoin(organisationId))
    .leftJoin(users, eq(users.id, campaigns.updatedByUserId))
    .where(ofParent)
    .orderBy(desc(campaigns.createdAt))
    .limit(RSS_ISSUES_SHOWN);
  const [total] = await tx.select({ n: count() }).from(campaigns).where(ofParent);
  return {
    settings: row.rss!,
    nextCheckAt: iso(row.rssNextCheckAt),
    lastCheckedAt: iso(row.rssLastCheckedAt),
    lastError: row.rssLastError,
    issues: issues.map(summary),
    issueCount: total?.n ?? 0,
  };
}

async function rssParent(tx: Transaction, organisationId: string, parentId: string) {
  const [parent] = await tx
    .select({ id: campaigns.id, name: campaigns.name })
    .from(campaigns)
    .where(and(eq(campaigns.organisationId, organisationId), eq(campaigns.id, parentId)));
  return parent ?? null;
}

const RSS_ISSUES_SHOWN = 20;

/** Test emails sent by the organisation in the last hour (each recipient counts). */
/** Delivery progress from the frozen recipients (one indexed scan of the campaign's rows). */
async function deliveryProgress(
  tx: Transaction,
  organisationId: string,
  campaign: {
    id: string;
    startedAt: Date | null;
    completedAt: Date | null;
    pausedAt: Date | null;
    pauseReason: string | null;
    abWinner?: number | null;
  },
): Promise<CampaignDelivery> {
  const [row] = await tx
    .select({
      total: count(),
      pending:
        sql<number>`count(*) filter (where ${campaignRecipients.status} = 'pending')`.mapWith(
          Number,
        ),
      sending:
        sql<number>`count(*) filter (where ${campaignRecipients.status} = 'sending')`.mapWith(
          Number,
        ),
      held: sql<number>`count(*) filter (where ${campaignRecipients.status} = 'held')`.mapWith(
        Number,
      ),
      sent: sql<number>`count(*) filter (where ${campaignRecipients.status} = 'sent')`.mapWith(
        Number,
      ),
      failed: sql<number>`count(*) filter (where ${campaignRecipients.status} = 'failed')`.mapWith(
        Number,
      ),
      skipped:
        sql<number>`count(*) filter (where ${campaignRecipients.status} = 'skipped')`.mapWith(
          Number,
        ),
      delivered: sql<number>`count(${campaignRecipients.deliveredAt})`.mapWith(Number),
      bounced: sql<number>`count(${campaignRecipients.bouncedAt})`.mapWith(Number),
      complained: sql<number>`count(${campaignRecipients.complainedAt})`.mapWith(Number),
      unsubscribed: sql<number>`count(${campaignRecipients.unsubscribedAt})`.mapWith(Number),
    })
    .from(campaignRecipients)
    .where(
      and(
        eq(campaignRecipients.organisationId, organisationId),
        eq(campaignRecipients.campaignId, campaign.id),
      ),
    );
  const decided = campaign.abWinner !== null && campaign.abWinner !== undefined;
  return {
    total: row?.total ?? 0,
    // Once an A/B test is decided, held recipients are simply waiting their turn.
    pending: (row?.pending ?? 0) + (decided ? (row?.held ?? 0) : 0),
    held: decided ? 0 : (row?.held ?? 0),
    sending: row?.sending ?? 0,
    sent: row?.sent ?? 0,
    failed: row?.failed ?? 0,
    skipped: row?.skipped ?? 0,
    delivered: row?.delivered ?? 0,
    bounced: row?.bounced ?? 0,
    complained: row?.complained ?? 0,
    unsubscribed: row?.unsubscribed ?? 0,
    startedAt: iso(campaign.startedAt),
    completedAt: iso(campaign.completedAt),
    pausedAt: iso(campaign.pausedAt),
    pauseReason: campaign.pauseReason,
  };
}

async function testEmailsThisHour(tx: Transaction, organisationId: string): Promise<number> {
  const [row] = await tx
    .select({
      n: sql<number>`coalesce(sum(cardinality(${campaignTestSends.userIds})), 0)`.mapWith(Number),
    })
    .from(campaignTestSends)
    .where(
      and(
        eq(campaignTestSends.organisationId, organisationId),
        sql`${campaignTestSends.createdAt} > now() - interval '1 hour'`,
      ),
    );
  return row?.n ?? 0;
}

export async function campaignRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/campaigns', async (request) => {
    const auth = await requireAuth(request);
    const { archived } = parseInput(campaignListQuerySchema, request.query);
    const items = await inActiveOrganisation(
      app.db,
      auth,
      'campaigns:read',
      async ({ tx, organisationId }) => {
        const rows = await tx
          .select(summaryColumns)
          .from(campaigns)
          .leftJoin(audiences, audienceJoin(organisationId))
          .leftJoin(users, eq(users.id, campaigns.updatedByUserId))
          .where(
            and(
              eq(campaigns.organisationId, organisationId),
              inArray(campaigns.kind, [...MANAGED_KINDS]),
              // An RSS campaign's issues are listed on its page (ADR-0029).
              isNull(campaigns.rssParentId),
              archived ? isNotNull(campaigns.archivedAt) : isNull(campaigns.archivedAt),
            ),
          )
          .orderBy(desc(campaigns.updatedAt))
          .limit(CAMPAIGN_LIMITS.campaigns);
        return rows.map(summary);
      },
    );
    return { campaigns: items };
  });

  app.get('/api/campaigns/:id', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    return inActiveOrganisation(
      app.db,
      auth,
      'campaigns:read',
      async ({ tx, organisationId }): Promise<CampaignDetail> => {
        const [row] = await tx
          .select({
            ...summaryColumns,
            designId: campaigns.designId,
            fromName: campaigns.fromName,
            fromEmail: campaigns.fromEmail,
            replyTo: campaigns.replyTo,
            segmentId: segments.id,
            segmentName: segments.name,
            excludeAudienceIds: campaigns.excludeAudienceIds,
            excludeSegmentIds: campaigns.excludeSegmentIds,
            trackOpens: campaigns.trackOpens,
            trackClicks: campaigns.trackClicks,
            failureReason: campaigns.failureReason,
            cancelledAt: campaigns.cancelledAt,
            createdAt: campaigns.createdAt,
            startedAt: campaigns.startedAt,
            pausedAt: campaigns.pausedAt,
            pauseReason: campaigns.pauseReason,
            abTest: campaigns.abTest,
            abDecideAt: campaigns.abDecideAt,
            abDecidedAt: campaigns.abDecidedAt,
            abWinner: campaigns.abWinner,
            abWinnerByPerson: campaigns.abWinnerByPerson,
            abResults: campaigns.abResults,
            dataFields: campaigns.dataFields,
            pauseCause: campaigns.pauseCause,
            rss: campaigns.rss,
            rssNextCheckAt: campaigns.rssNextCheckAt,
            rssLastCheckedAt: campaigns.rssLastCheckedAt,
            rssLastError: campaigns.rssLastError,
            rssParentId: campaigns.rssParentId,
            preheader: sql<string>`coalesce(${emailDesigns.document} -> 'settings' ->> 'preheader', '')`,
          })
          .from(campaigns)
          .innerJoin(
            emailDesigns,
            and(
              eq(emailDesigns.organisationId, organisationId),
              eq(emailDesigns.id, campaigns.designId),
            ),
          )
          .leftJoin(audiences, audienceJoin(organisationId))
          .leftJoin(
            segments,
            and(eq(segments.organisationId, organisationId), eq(segments.id, campaigns.segmentId)),
          )
          .leftJoin(users, eq(users.id, campaigns.updatedByUserId))
          .where(regularCampaign(organisationId, id));
        if (!row) throw notFound('Campaign not found.');
        // Once recipients are frozen there is progress to show.
        const delivery = row.queuedAt
          ? await deliveryProgress(tx, organisationId, { ...row, id: row.id })
          : null;
        const abTest = row.abTest
          ? {
              ...row.abTest,
              decideAt: iso(row.abDecideAt),
              decidedAt: iso(row.abDecidedAt),
              winner: row.abWinner,
              winnerChosenByPerson: row.abWinnerByPerson,
              // What decided it, once decided; live while the test runs.
              results: row.abResults
                ? row.abResults
                : row.queuedAt
                  ? await abResults(tx, organisationId, row.id, row.abTest.versions.length + 1)
                  : null,
            }
          : null;
        return {
          ...summary(row),
          designId: row.designId,
          fromName: row.fromName,
          fromEmail: row.fromEmail,
          replyTo: row.replyTo,
          preheader: row.preheader,
          segment:
            row.segmentId && row.segmentName !== null
              ? { id: row.segmentId, name: row.segmentName }
              : null,
          excludeAudienceIds: row.excludeAudienceIds,
          excludeSegmentIds: row.excludeSegmentIds,
          trackOpens: row.trackOpens,
          trackClicks: row.trackClicks,
          abTest,
          dataFields: row.dataFields,
          pauseCause: row.pauseCause,
          rss: row.kind === 'rss' && row.rss ? await rssState(tx, organisationId, row) : null,
          rssParent: row.rssParentId ? await rssParent(tx, organisationId, row.rssParentId) : null,
          failureReason: row.failureReason,
          cancelledAt: iso(row.cancelledAt),
          createdAt: row.createdAt.toISOString(),
          delivery,
        };
      },
    );
  });

  app.post('/api/campaigns', async (request, reply) => {
    const auth = await requireAuth(request);
    const input = parseInput(campaignCreateSchema, request.body);
    const id = await inActiveOrganisation(
      app.db,
      auth,
      'campaigns:write',
      async ({ tx, organisationId }) => {
        await requireCampaignRoom(tx, organisationId);
        let document: EmailDocument;
        if (input.source.type === 'design') {
          const [source] = await tx
            .select({ document: emailDesigns.document })
            .from(emailDesigns)
            .where(
              and(
                eq(emailDesigns.organisationId, organisationId),
                eq(emailDesigns.id, input.source.id),
                inArray(emailDesigns.kind, ['design', 'template']),
              ),
            );
          if (!source) {
            throw new AppError(400, 'VALIDATION_FAILED', 'Choose an email or template.', {
              source: ['Email or template not found'],
            });
          }
          document = source.document;
        } else if (input.source.type === 'library') {
          const key = input.source.key;
          const template = LIBRARY.find((t) => t.key === key);
          if (!template) {
            throw new AppError(400, 'VALIDATION_FAILED', 'Choose a template.', {
              source: ['Template not found'],
            });
          }
          document = await withDefaultBrandKit(tx, organisationId, template.document);
        } else {
          document = await withDefaultBrandKit(tx, organisationId, starterDocument());
        }
        // An RSS campaign starts with the block its posts go in (ADR-0029).
        if (input.kind === 'rss') document = withRssBlock(document);
        const newId = await insertCampaign(
          tx,
          organisationId,
          auth.user.id,
          // A transactional email has no audience and sends whatever it is sent.
          {
            name: input.name,
            kind: input.kind,
            ...(input.kind === 'rss' && {
              rss: { ...DEFAULT_RSS_SETTINGS, timeZone: input.timeZone ?? 'UTC' },
            }),
          },
          document,
        );
        await recordAudit(tx, {
          organisationId,
          actorUserId: auth.user.id,
          action: 'campaign.created',
          targetType: 'campaign',
          targetId: newId,
          metadata: { source: input.source.type, kind: input.kind },
          ipAddress: clientMeta(request).ipAddress,
        });
        return newId;
      },
    );
    reply.code(201);
    return { id };
  });

  app.patch('/api/campaigns/:id', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const input = parseInput(campaignUpdateSchema, request.body);
    await inActiveOrganisation(app.db, auth, 'campaigns:write', async ({ tx, organisationId }) => {
      const { campaign, design } = await lockCampaign(tx, organisationId, id);
      if (!isCampaignChangeable(campaign.kind, campaign.status, campaign.pauseCause)) {
        throw notEditable(campaign.status, campaign.kind);
      }
      requireSettingsForKind(campaign.kind, input);
      await requireOwnIds(tx, organisationId, input);
      const audienceId = input.audienceId !== undefined ? input.audienceId : campaign.audienceId;
      const excluded = input.excludeAudienceIds ?? campaign.excludeAudienceIds;
      if (audienceId && excluded.includes(audienceId)) {
        throw new AppError(400, 'VALIDATION_FAILED', 'Check the exclusions.', {
          excludeAudienceIds: ['The audience being sent to cannot also be excluded'],
        });
      }
      const { preheader, ...settings } = input;
      await tx
        .update(campaigns)
        .set({ ...settings, updatedByUserId: auth.user.id, updatedAt: new Date() })
        .where(regularCampaign(organisationId, id));

      // The email keeps the campaign's name and holds its preview text. Changing
      // either is a new revision, so an open builder reloads rather than overwrites.
      const nameChanged = input.name !== undefined && input.name !== campaign.name;
      const preheaderChanged =
        preheader !== undefined && preheader !== (design.document.settings.preheader ?? '');
      if (nameChanged || preheaderChanged) {
        const document: EmailDocument = preheaderChanged
          ? { ...design.document, settings: { ...design.document.settings, preheader } }
          : design.document;
        await tx
          .update(emailDesigns)
          .set({
            ...(nameChanged && { name: designName(input.name!) }),
            ...(preheaderChanged && { document }),
            revision: design.revision + 1,
            updatedByUserId: auth.user.id,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(emailDesigns.organisationId, organisationId),
              eq(emailDesigns.id, campaign.designId),
            ),
          );
      }
      await recordAudit(tx, {
        organisationId,
        actorUserId: auth.user.id,
        action: 'campaign.updated',
        targetType: 'campaign',
        targetId: id,
        // Which settings changed, not their values.
        metadata: { fields: Object.keys(input).sort() },
        ipAddress: clientMeta(request).ipAddress,
      });
    });
    reply.code(204);
  });

  app.delete('/api/campaigns/:id', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    await inActiveOrganisation(app.db, auth, 'campaigns:write', async ({ tx, organisationId }) => {
      const { campaign } = await lockCampaign(tx, organisationId, id);
      if (!isCampaignDeletable(campaign.status)) {
        throw wrongStatus('Only drafts and campaigns that were not sent can be deleted.');
      }
      // Cancelled or failed part-way: some people received it, so its results stay.
      if (campaign.startedAt) {
        throw wrongStatus('This campaign was sent to some people. Archive it instead.');
      }
      await tx.delete(campaigns).where(regularCampaign(organisationId, id));
      await tx
        .delete(emailDesigns)
        .where(
          and(
            eq(emailDesigns.organisationId, organisationId),
            eq(emailDesigns.id, campaign.designId),
          ),
        );
      await recordAudit(tx, {
        organisationId,
        actorUserId: auth.user.id,
        action: 'campaign.deleted',
        targetType: 'campaign',
        targetId: id,
        metadata: { name: campaign.name, status: campaign.status },
        ipAddress: clientMeta(request).ipAddress,
      });
    });
    reply.code(204);
  });

  app.post('/api/campaigns/:id/duplicate', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const newId = await inActiveOrganisation(
      app.db,
      auth,
      'campaigns:write',
      async ({ tx, organisationId }) => {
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
          .where(regularCampaign(organisationId, id));
        if (!source) throw notFound('Campaign not found.');
        await requireCampaignRoom(tx, organisationId);
        const c = source.campaign;
        const name = `${c.name} (copy)`.slice(0, CAMPAIGN_LIMITS.name);
        const copyId = await insertCampaign(
          tx,
          organisationId,
          auth.user.id,
          {
            name,
            fromName: c.fromName,
            fromEmail: c.fromEmail,
            replyTo: c.replyTo,
            subject: c.subject,
            audienceId: c.audienceId,
            segmentId: c.segmentId,
            excludeAudienceIds: c.excludeAudienceIds,
            excludeSegmentIds: c.excludeSegmentIds,
            trackOpens: c.trackOpens,
            trackClicks: c.trackClicks,
            abTest: c.abTest,
            kind: c.kind,
            dataFields: c.dataFields,
            rss: c.rss,
          },
          source.document,
        );
        await recordAudit(tx, {
          organisationId,
          actorUserId: auth.user.id,
          action: 'campaign.duplicated',
          targetType: 'campaign',
          targetId: copyId,
          metadata: { sourceId: id },
          ipAddress: clientMeta(request).ipAddress,
        });
        return copyId;
      },
    );
    reply.code(201);
    return { id: newId };
  });

  for (const archive of [true, false]) {
    app.post(`/api/campaigns/:id/${archive ? 'archive' : 'unarchive'}`, async (request, reply) => {
      const auth = await requireAuth(request);
      const { id } = parseInput(idParams, request.params);
      await inActiveOrganisation(
        app.db,
        auth,
        'campaigns:write',
        async ({ tx, organisationId }) => {
          const { campaign } = await lockCampaign(tx, organisationId, id);
          if (archive && !isCampaignArchivable(campaign.status)) {
            throw wrongStatus('Scheduled or sending campaigns cannot be archived.');
          }
          if (archive === (campaign.archivedAt !== null)) return;
          await tx
            .update(campaigns)
            .set({ archivedAt: archive ? new Date() : null, updatedAt: new Date() })
            .where(regularCampaign(organisationId, id));
          await recordAudit(tx, {
            organisationId,
            actorUserId: auth.user.id,
            action: archive ? 'campaign.archived' : 'campaign.unarchived',
            targetType: 'campaign',
            targetId: id,
            ipAddress: clientMeta(request).ipAddress,
          });
        },
      );
      reply.code(204);
    });
  }

  app.get('/api/campaigns/:id/check', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    return inActiveOrganisation(
      app.db,
      auth,
      'campaigns:read',
      async ({ tx, organisationId }): Promise<CampaignCheck> => {
        const [row] = await tx
          .select({ campaign: campaigns, document: emailDesigns.document })
          .from(campaigns)
          .innerJoin(
            emailDesigns,
            and(
              eq(emailDesigns.organisationId, organisationId),
              eq(emailDesigns.id, campaigns.designId),
            ),
          )
          .where(regularCampaign(organisationId, id));
        if (!row) throw notFound('Campaign not found.');
        return checkCampaign(tx, organisationId, row.campaign, row.document, {
          domainPolicy: app.config.SENDING_DOMAIN_POLICY,
        });
      },
    );
  });

  /**
   * Send a test to members of the organisation (never to other addresses, so
   * this cannot be used to send mail to strangers). Rendered here, sent by the
   * worker; limited per organisation per hour.
   */
  app.post('/api/campaigns/:id/test', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const { userIds } = parseInput(campaignTestSchema, request.body);
    const prepared = await inActiveOrganisation(
      app.db,
      auth,
      'campaigns:write',
      async ({ tx, organisationId }) => {
        const [row] = await tx
          .select({ subject: campaigns.subject, document: emailDesigns.document })
          .from(campaigns)
          .innerJoin(
            emailDesigns,
            and(
              eq(emailDesigns.organisationId, organisationId),
              eq(emailDesigns.id, campaigns.designId),
            ),
          )
          .where(anyCampaign(organisationId, id));
        if (!row) throw notFound('Campaign not found.');
        const members = await tx
          .select({ userId: memberships.userId })
          .from(memberships)
          .where(
            and(
              eq(memberships.organisationId, organisationId),
              inArray(memberships.userId, userIds),
            ),
          );
        if (members.length !== userIds.length) {
          throw new AppError(
            400,
            'VALIDATION_FAILED',
            'Test emails go to members of this organisation.',
            {
              userIds: ['Choose members of this organisation'],
            },
          );
        }
        if (
          (await testEmailsThisHour(tx, organisationId)) + userIds.length >
          CAMPAIGN_LIMITS.testEmailsPerHour
        ) {
          throw testLimit();
        }
        return { ...row, mergeTags: await organisationMergeTags(tx, organisationId) };
      },
    );

    // Rendered outside any transaction, one render per user at a time.
    const rendered = await renderAsUser(app, auth.user.id, request.log, () =>
      app.renderer.render(prepared.document, {
        mergeTags: prepared.mergeTags,
        title: prepared.subject || undefined,
        socialIconBaseUrl: socialIconBaseUrl(app.config),
      }),
    );

    const result = await inActiveOrganisation(
      app.db,
      auth,
      'campaigns:write',
      async ({ tx, organisationId }): Promise<CampaignTestSent> => {
        // Deleted while rendering: 404, not a foreign key error (AUD-141).
        const [still] = await tx
          .select({ id: campaigns.id })
          .from(campaigns)
          .where(anyCampaign(organisationId, id))
          .for('share');
        if (!still) throw notFound('Campaign not found.');
        // The hourly limit again, under a lock, now that the send is certain.
        await lockForLimit(tx, organisationId, 'campaign_tests');
        const used = await testEmailsThisHour(tx, organisationId);
        if (used + userIds.length > CAMPAIGN_LIMITS.testEmailsPerHour) throw testLimit();
        const [row] = await tx
          .insert(campaignTestSends)
          .values({
            organisationId,
            campaignId: id,
            requestedByUserId: auth.user.id,
            userIds,
            subject: prepared.subject,
            html: rendered.html,
            text: rendered.text,
            merge: rendered.merge,
          })
          .returning({ id: campaignTestSends.id });
        const job: CampaignTestEmailJob = { organisationId, testSendId: row!.id };
        await app.jobs.send(QUEUES.campaignTestEmail.name, job, { db: transactionExecutor(tx) });
        await recordAudit(tx, {
          organisationId,
          actorUserId: auth.user.id,
          action: 'campaign.test_sent',
          targetType: 'campaign',
          targetId: id,
          metadata: { recipients: userIds.length },
          ipAddress: clientMeta(request).ipAddress,
        });
        return {
          sent: userIds.length,
          remaining: CAMPAIGN_LIMITS.testEmailsPerHour - used - userIds.length,
        };
      },
    );
    reply.code(202);
    return result;
  });

  /**
   * Schedule (or send now). Needs `campaigns:send`, a campaign with no
   * errors, and the recipient count the person confirmed. The dispatch job is
   * written in the same transaction, so a scheduled campaign always has one.
   */
  app.post('/api/campaigns/:id/schedule', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const input = parseInput(campaignScheduleSchema, request.body);
    const now = Date.now();
    const sendAt = input.sendAt === 'now' ? new Date(now) : new Date(input.sendAt);
    if (input.sendAt !== 'now') {
      if (sendAt.getTime() < now) {
        throw new AppError(400, 'VALIDATION_FAILED', 'Choose a time in the future.', {
          sendAt: ['This time has passed'],
        });
      }
      if (sendAt.getTime() > now + CAMPAIGN_LIMITS.scheduleMaxDays * 24 * 3600 * 1000) {
        throw new AppError(400, 'VALIDATION_FAILED', 'Choose a time within a year.', {
          sendAt: [`Schedule at most ${CAMPAIGN_LIMITS.scheduleMaxDays} days ahead`],
        });
      }
    }
    return inActiveOrganisation(app.db, auth, 'campaigns:send', async ({ tx, organisationId }) => {
      const { campaign, design } = await lockCampaign(tx, organisationId, id);
      if (campaign.kind === 'transactional') {
        throw wrongStatus('A transactional email is started, not scheduled.');
      }
      if (campaign.kind === 'rss') {
        throw wrongStatus('An RSS campaign is started: it then sends on its own schedule.');
      }
      if (!isCampaignEditable(campaign.status)) {
        throw wrongStatus('Only a draft can be scheduled.');
      }
      if (campaign.archivedAt) throw wrongStatus('Unarchive the campaign first.');
      const check = await checkCampaign(tx, organisationId, campaign, design.document, {
        domainPolicy: app.config.SENDING_DOMAIN_POLICY,
      });
      if (!check.ready) {
        throw new AppError(
          409,
          'CAMPAIGN_NOT_READY',
          'Fix the problems in the checks before sending.',
          { issues: check.issues.filter((i) => i.severity === 'error').map((i) => i.message) },
        );
      }
      if (check.recipients !== input.confirmRecipients) {
        throw new AppError(
          409,
          'RECIPIENTS_CHANGED',
          `The number of recipients has changed to ${check.recipients}. Check it and confirm again.`,
        );
      }
      await tx
        .update(campaigns)
        .set({
          status: 'scheduled',
          scheduledAt: sendAt,
          failureReason: null,
          updatedByUserId: auth.user.id,
          updatedAt: new Date(),
        })
        .where(regularCampaign(organisationId, id));
      const job: CampaignDispatchJob = {
        organisationId,
        campaignId: id,
        scheduledAt: sendAt.toISOString(),
      };
      await app.jobs.send(QUEUES.campaignDispatch.name, job, {
        startAfter: sendAt,
        db: transactionExecutor(tx),
      });
      await recordAudit(tx, {
        organisationId,
        actorUserId: auth.user.id,
        action: 'campaign.scheduled',
        targetType: 'campaign',
        targetId: id,
        metadata: {
          sendAt: sendAt.toISOString(),
          now: input.sendAt === 'now',
          recipients: check.recipients,
        },
        ipAddress: clientMeta(request).ipAddress,
      });
      return { status: 'scheduled' as const, scheduledAt: sendAt.toISOString() };
    });
  });

  app.post('/api/campaigns/:id/unschedule', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    await inActiveOrganisation(app.db, auth, 'campaigns:send', async ({ tx, organisationId }) => {
      const { campaign } = await lockCampaign(tx, organisationId, id);
      if (campaign.status !== 'scheduled') {
        throw wrongStatus('Only a scheduled campaign can be unscheduled.');
      }
      await tx
        .update(campaigns)
        .set({
          status: 'draft',
          scheduledAt: null,
          updatedByUserId: auth.user.id,
          updatedAt: new Date(),
        })
        .where(regularCampaign(organisationId, id));
      await recordAudit(tx, {
        organisationId,
        actorUserId: auth.user.id,
        action: 'campaign.unscheduled',
        targetType: 'campaign',
        targetId: id,
        ipAddress: clientMeta(request).ipAddress,
      });
    });
    reply.code(204);
  });

  /** Cancel for good. Recipients already sent stay sent; the rest are never sent. */
  app.post('/api/campaigns/:id/cancel', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    await inActiveOrganisation(app.db, auth, 'campaigns:send', async ({ tx, organisationId }) => {
      const { campaign } = await lockCampaign(tx, organisationId, id);
      if (!isCampaignCancellable(campaign.status)) {
        throw wrongStatus('Only a campaign that is scheduled or being sent can be cancelled.');
      }
      await tx
        .update(campaigns)
        .set({
          status: 'cancelled',
          cancelledAt: new Date(),
          updatedByUserId: auth.user.id,
          updatedAt: new Date(),
        })
        .where(regularCampaign(organisationId, id));
      // A transactional email's requests never sent: their data goes (ADR-0028).
      if (campaign.kind === 'transactional') {
        await tx.execute(sql`
          update campaign_recipients set data = null
          where organisation_id = ${organisationId} and campaign_id = ${id} and data is not null`);
      }
      // The rendered copy is only needed while sending.
      await tx
        .delete(campaignContents)
        .where(
          and(
            eq(campaignContents.organisationId, organisationId),
            eq(campaignContents.campaignId, id),
          ),
        );
      await recordAudit(tx, {
        organisationId,
        actorUserId: auth.user.id,
        action: 'campaign.cancelled',
        targetType: 'campaign',
        targetId: id,
        metadata: { from: campaign.status },
        ipAddress: clientMeta(request).ipAddress,
      });
    });
    reply.code(204);
  });

  /**
   * Pause delivery. The delivery job checks before every message, so at most
   * the messages already being handed to the provider still go; nothing more
   * is sent until resumed.
   */
  app.post('/api/campaigns/:id/pause', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    await inActiveOrganisation(app.db, auth, 'campaigns:send', async ({ tx, organisationId }) => {
      const { campaign } = await lockCampaign(tx, organisationId, id);
      if (!isCampaignPausable(campaign.status)) {
        throw wrongStatus('Only a campaign that is being sent can be paused.');
      }
      await tx
        .update(campaigns)
        .set({
          status: 'paused',
          pausedAt: new Date(),
          pauseReason: null,
          pauseCause: null,
          updatedByUserId: auth.user.id,
          updatedAt: new Date(),
        })
        .where(regularCampaign(organisationId, id));
      await recordAudit(tx, {
        organisationId,
        actorUserId: auth.user.id,
        action: 'campaign.paused',
        targetType: 'campaign',
        targetId: id,
        metadata: { from: campaign.status },
        ipAddress: clientMeta(request).ipAddress,
      });
    });
    reply.code(204);
  });

  /** Resume a paused campaign: its delivery job is queued in the same transaction. */
  app.post('/api/campaigns/:id/resume', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    await inActiveOrganisation(app.db, auth, 'campaigns:send', async ({ tx, organisationId }) => {
      const { campaign, design } = await lockCampaign(tx, organisationId, id);
      if (!isCampaignResumable(campaign.status)) {
        throw wrongStatus('Only a paused campaign can be resumed.');
      }
      // A transactional email may have been changed while paused: check it
      // again and send the new version from now on (ADR-0028).
      if (campaign.kind === 'transactional' || campaign.kind === 'rss') {
        await publishLive(tx, organisationId, campaign, design.document);
      }
      const now = new Date();
      await tx
        .update(campaigns)
        .set({
          status: campaign.startedAt ? 'sending' : 'queued',
          pausedAt: null,
          pauseReason: null,
          pauseCause: null,
          // Checks missed while paused are not made up: the next is on schedule (ADR-0029).
          ...(campaign.kind === 'rss' && {
            rssNextCheckAt: nextRssSlot(now, campaign.rss as RssSettings),
          }),
          updatedByUserId: auth.user.id,
          updatedAt: now,
        })
        .where(regularCampaign(organisationId, id));
      // An RSS campaign sends nothing itself.
      if (campaign.kind !== 'rss') await wakeDelivery(tx, organisationId, id);
      await recordAudit(tx, {
        organisationId,
        actorUserId: auth.user.id,
        action: 'campaign.resumed',
        targetType: 'campaign',
        targetId: id,
        ipAddress: clientMeta(request).ipAddress,
      });
    });
    reply.code(204);
  });

  /**
   * Start a transactional email (ADR-0028): after the checks, it accepts
   * requests through the API until paused or cancelled. Start an RSS campaign
   * (ADR-0029): its feed is checked on schedule from now on, and posts
   * published from now on are sent.
   */
  app.post('/api/campaigns/:id/start', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    return inActiveOrganisation(app.db, auth, 'campaigns:send', async ({ tx, organisationId }) => {
      const { campaign, design } = await lockCampaign(tx, organisationId, id);
      if (campaign.kind !== 'transactional' && campaign.kind !== 'rss') {
        throw wrongStatus(
          'Only a transactional email or an RSS campaign is started; schedule a campaign instead.',
        );
      }
      if (campaign.status !== 'draft') throw wrongStatus('This email has already been started.');
      if (campaign.archivedAt) throw wrongStatus('Unarchive the email first.');
      await publishLive(tx, organisationId, campaign, design.document);
      const now = new Date();
      await tx
        .update(campaigns)
        .set(
          campaign.kind === 'rss'
            ? {
                status: 'sending',
                startedAt: now,
                rssSince: now,
                rssSeen: [],
                rssLastCheckedAt: null,
                rssLastError: null,
                rssNextCheckAt: nextRssSlot(now, campaign.rss as RssSettings),
                updatedByUserId: auth.user.id,
                updatedAt: now,
              }
            : {
                status: 'sending',
                queuedAt: now,
                startedAt: now,
                // Messages are counted from their rows, not on the campaign (ADR-0028).
                recipientCount: null,
                updatedByUserId: auth.user.id,
                updatedAt: now,
              },
        )
        .where(regularCampaign(organisationId, id));
      await recordAudit(tx, {
        organisationId,
        actorUserId: auth.user.id,
        action: 'campaign.started',
        targetType: 'campaign',
        targetId: id,
        ipAddress: clientMeta(request).ipAddress,
      });
      return { status: 'sending' as const };
    });
  });

  /**
   * Check a transactional email or RSS campaign and make its current version
   * the one sent: the stored render is dropped, so delivery renders this
   * version next, and an RSS campaign's next issues are made from it.
   */
  async function publishLive(
    tx: Transaction,
    organisationId: string,
    campaign: typeof campaigns.$inferSelect,
    document: EmailDocument,
  ) {
    const check = await checkCampaign(tx, organisationId, campaign, document, {
      domainPolicy: app.config.SENDING_DOMAIN_POLICY,
    });
    if (!check.ready) {
      throw new AppError(
        409,
        'CAMPAIGN_NOT_READY',
        'Fix the problems in the checks before sending.',
        {
          issues: check.issues.filter((i) => i.severity === 'error').map((i) => i.message),
        },
      );
    }
    await tx
      .update(campaigns)
      .set({ sentDocument: document })
      .where(regularCampaign(organisationId, campaign.id));
    await tx
      .delete(campaignContents)
      .where(
        and(
          eq(campaignContents.organisationId, organisationId),
          eq(campaignContents.campaignId, campaign.id),
        ),
      );
  }

  /**
   * Choose an A/B test's winner now, rather than waiting (ADR-0027): the
   * chosen version goes to everyone held.
   */
  app.post('/api/campaigns/:id/ab-winner', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const { version } = parseInput(abWinnerSchema, request.body);
    await inActiveOrganisation(app.db, auth, 'campaigns:send', async ({ tx, organisationId }) => {
      const { campaign } = await lockCampaign(tx, organisationId, id);
      if (!campaign.abTest) throw wrongStatus('This campaign is not an A/B test.');
      if (campaign.abDecidedAt) {
        throw wrongStatus('The winner has already been chosen.');
      }
      if (
        campaign.status !== 'queued' &&
        campaign.status !== 'sending' &&
        campaign.status !== 'paused'
      ) {
        throw wrongStatus('A winner can be chosen once the test has started.');
      }
      if (version > campaign.abTest.versions.length) {
        throw new AppError(400, 'VALIDATION_FAILED', 'Choose one of the versions.', {
          version: ['Choose one of the versions'],
        });
      }
      await chooseAbWinner(tx, {
        organisationId,
        campaignId: id,
        winner: version,
        results: await abResults(tx, organisationId, id, campaign.abTest.versions.length + 1),
        byPerson: true,
        actorUserId: auth.user.id,
        ipAddress: clientMeta(request).ipAddress,
      });
      // Paused stays paused: resuming sends the winner.
      if (campaign.status !== 'paused') await wakeDelivery(tx, organisationId, id);
    });
    reply.code(204);
  });

  /**
   * Queue the campaign's delivery job now, in this transaction. A job delayed
   * by an earlier back-off (or an A/B test's wait) holds the campaign's one
   * waiting slot, so the new one is then dropped: bring that one forward.
   */
  const wakeDelivery = (tx: Transaction, organisationId: string, id: string) =>
    wakeCampaignDelivery(app.jobs, tx, organisationId, id);

  /**
   * The delivery log: who it went to and what happened, newest state per
   * recipient. Shows contact addresses, so it also needs `contacts:read`.
   */
  app.get('/api/campaigns/:id/recipients', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const query = parseInput(recipientLogQuerySchema, request.query);
    return inActiveOrganisation(
      app.db,
      auth,
      'campaigns:read',
      async ({ tx, organisationId, role }): Promise<CampaignRecipientPage> => {
        if (!hasPermission(role, 'contacts:read')) throw forbidden();
        const [campaign] = await tx
          .select({ id: campaigns.id, abWinner: campaigns.abWinner })
          .from(campaigns)
          .where(regularCampaign(organisationId, id));
        if (!campaign) throw notFound('Campaign not found.');
        // Once an A/B test is decided, held recipients are simply waiting their turn.
        const decided = campaign.abWinner !== null;
        const r = campaignRecipients;
        const filter = (() => {
          switch (query.status) {
            case undefined:
              return undefined;
            case 'bounced':
              return isNotNull(r.bouncedAt);
            case 'complained':
              return isNotNull(r.complainedAt);
            case 'unsubscribed':
              return isNotNull(r.unsubscribedAt);
            case 'pending':
              return decided ? inArray(r.status, ['pending', 'held']) : eq(r.status, 'pending');
            default:
              return eq(r.status, query.status);
          }
        })();
        const limit = DELIVERY_LIMITS.logPageSize;
        const rows = await tx
          .select({
            id: r.id,
            contactId: contacts.id,
            email: contacts.email,
            firstName: contacts.firstName,
            lastName: contacts.lastName,
            status: r.status,
            failure: r.failure,
            attempts: r.attempts,
            sentAt: r.sentAt,
            deliveredAt: r.deliveredAt,
            bouncedAt: r.bouncedAt,
            bounceType: r.bounceType,
            complainedAt: r.complainedAt,
            unsubscribedAt: r.unsubscribedAt,
          })
          .from(r)
          .leftJoin(
            contacts,
            and(eq(contacts.organisationId, organisationId), eq(contacts.id, r.contactId)),
          )
          .where(
            and(
              eq(r.organisationId, organisationId),
              eq(r.campaignId, id),
              filter,
              query.after !== undefined ? sql`${r.id} > ${query.after}` : undefined,
            ),
          )
          .orderBy(r.id)
          .limit(limit + 1);
        const page = rows.slice(0, limit);
        return {
          recipients: page.map((row) => ({
            id: row.id,
            contact:
              row.contactId && row.email !== null
                ? {
                    id: row.contactId,
                    email: row.email,
                    name: [row.firstName, row.lastName].filter(Boolean).join(' '),
                  }
                : null,
            status: decided && row.status === 'held' ? 'pending' : row.status,
            failure: row.failure,
            attempts: row.attempts,
            sentAt: iso(row.sentAt),
            deliveredAt: iso(row.deliveredAt),
            bouncedAt: iso(row.bouncedAt),
            bounceType: row.bounceType,
            complainedAt: iso(row.complainedAt),
            unsubscribedAt: iso(row.unsubscribedAt),
          })),
          next: rows.length > limit ? (page[page.length - 1]?.id ?? null) : null,
        };
      },
    );
  });
}

function testLimit(): AppError {
  return new AppError(
    429,
    'TEST_LIMIT',
    `Your organisation can send ${CAMPAIGN_LIMITS.testEmailsPerHour} test emails an hour. Try again later.`,
  );
}
