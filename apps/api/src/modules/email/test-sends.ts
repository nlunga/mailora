/**
 * Test emails (ADR-0009), for a campaign's email or a saved design. They go
 * only to members of the organisation (never to other addresses, so this
 * cannot be used to send mail to strangers), are rendered here and sent by
 * the worker, and share one hourly limit per organisation.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  CAMPAIGN_LIMITS,
  type CampaignTestSent,
  type EmailDocument,
  type Permission,
} from '@mailora/shared';
import { socialIconBaseUrl } from '../../config.js';
import type { Transaction } from '../../db/client.js';
import { campaignTestSends, memberships, testSendUsage } from '../../db/schema/index.js';
import { QUEUES, type CampaignTestEmailJob } from '../../jobs/queue.js';
import { transactionExecutor } from '../../jobs/tx-executor.js';
import { recordAudit } from '../../lib/audit.js';
import { AppError } from '../../lib/errors.js';
import { clientMeta, type requireAuth } from '../../lib/http.js';
import { inActiveOrganisation } from '../../lib/organisation-scope.js';
import { organisationMergeTags } from '../campaigns/check.js';
import { lockForLimit } from '../contacts/service.js';
import { renderAsUser } from './routes.js';

export interface TestSendSource {
  permission: Permission;
  /** The email to send; throws when it is not in this organisation. */
  load: (
    tx: Transaction,
    organisationId: string,
  ) => Promise<{ subject: string; document: EmailDocument }>;
  /** Locks what the test belongs to; throws if it was deleted while rendering (AUD-141). */
  lock: (tx: Transaction, organisationId: string) => Promise<void>;
  /** Exactly one of the two. */
  owner: { campaignId: string } | { designId: string };
  audit: { action: string; targetType: string; targetId: string };
}

export async function sendTestEmail(
  app: FastifyInstance,
  request: FastifyRequest,
  auth: Awaited<ReturnType<typeof requireAuth>>,
  userIds: string[],
  source: TestSendSource,
): Promise<CampaignTestSent> {
  const prepared = await inActiveOrganisation(
    app.db,
    auth,
    source.permission,
    async ({ tx, organisationId }) => {
      const email = await source.load(tx, organisationId);
      const members = await tx
        .select({ userId: memberships.userId })
        .from(memberships)
        .where(
          and(eq(memberships.organisationId, organisationId), inArray(memberships.userId, userIds)),
        );
      if (members.length !== userIds.length) {
        throw new AppError(
          400,
          'VALIDATION_FAILED',
          'Test emails go to members of this organisation.',
          { userIds: ['Choose members of this organisation'] },
        );
      }
      if (
        (await testEmailsThisHour(tx, organisationId)) + userIds.length >
        CAMPAIGN_LIMITS.testEmailsPerHour
      ) {
        throw testLimit();
      }
      return { ...email, mergeTags: await organisationMergeTags(tx, organisationId) };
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

  return inActiveOrganisation(
    app.db,
    auth,
    source.permission,
    async ({ tx, organisationId }): Promise<CampaignTestSent> => {
      await source.lock(tx, organisationId);
      // The hourly limit again, under a lock, now that the send is certain.
      await lockForLimit(tx, organisationId, 'campaign_tests');
      const used = await testEmailsThisHour(tx, organisationId);
      if (used + userIds.length > CAMPAIGN_LIMITS.testEmailsPerHour) throw testLimit();
      await tx.insert(testSendUsage).values({ organisationId, recipients: userIds.length });
      const [row] = await tx
        .insert(campaignTestSends)
        .values({
          organisationId,
          ...source.owner,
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
        ...source.audit,
        metadata: { recipients: userIds.length },
        ipAddress: clientMeta(request).ipAddress,
      });
      return {
        sent: userIds.length,
        remaining: CAMPAIGN_LIMITS.testEmailsPerHour - used - userIds.length,
      };
    },
  );
}

/** From the usage record, which outlives the tests' campaign or design (AUD-614). */
async function testEmailsThisHour(tx: Transaction, organisationId: string): Promise<number> {
  const [row] = await tx
    .select({
      n: sql<number>`coalesce(sum(${testSendUsage.recipients}), 0)`.mapWith(Number),
    })
    .from(testSendUsage)
    .where(
      and(
        eq(testSendUsage.organisationId, organisationId),
        sql`${testSendUsage.createdAt} > now() - interval '1 hour'`,
      ),
    );
  return row?.n ?? 0;
}

function testLimit(): AppError {
  return new AppError(
    429,
    'TEST_LIMIT',
    `Your organisation can send ${CAMPAIGN_LIMITS.testEmailsPerHour} test emails an hour. Try again later.`,
  );
}
