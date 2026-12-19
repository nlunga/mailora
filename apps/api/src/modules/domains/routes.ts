/**
 * Sending domains (ADR-0011). Reading needs `deliverability:read`; adding,
 * checking and removing need `deliverability:manage` (owners and admins).
 */
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, asc, count, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  SENDING_DOMAIN_LIMITS,
  sendingDomainCreateSchema,
  type SendingDomain,
} from '@mailora/shared';
import { campaigns, sendingDomains } from '../../db/schema/index.js';
import { dkimKeyContext, generateDkimKey } from '../../delivery/dkim.js';
import { QUEUES, type DomainCheckJob, type DomainRemoveJob } from '../../jobs/queue.js';
import { transactionExecutor } from '../../jobs/tx-executor.js';
import { recordAudit } from '../../lib/audit.js';
import { AppError, isUniqueViolation, notFound, parseInput } from '../../lib/errors.js';
import { clientMeta, requireAuth, userRateLimitKey } from '../../lib/http.js';
import { inActiveOrganisation } from '../../lib/organisation-scope.js';
import { createSecretBox } from '../../lib/secret-box.js';
import { lockForLimit } from '../contacts/service.js';
import { domainView, type SendingDomainRow } from './service.js';

const idParams = z.object({ id: z.uuid() });

/** Adding generates an RSA key (CPU); checking does DNS lookups: a human pace. */
const manageLimit = {
  config: { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: userRateLimitKey } },
};

export async function sendingDomainRoutes(app: FastifyInstance): Promise<void> {
  const box = createSecretBox(app.config.DATA_ENCRYPTION_KEY);
  const view = (row: SendingDomainRow): SendingDomain =>
    domainView(row, { spfInclude: app.config.SENDING_SPF_INCLUDE });

  app.get('/api/sending-domains', async (request) => {
    const auth = await requireAuth(request);
    return inActiveOrganisation(
      app.db,
      auth,
      'deliverability:read',
      async ({ tx, organisationId }) => {
        const rows = await tx
          .select()
          .from(sendingDomains)
          .where(eq(sendingDomains.organisationId, organisationId))
          .orderBy(asc(sendingDomains.domain));
        return { domains: rows.map(view) };
      },
    );
  });

  app.get('/api/sending-domains/:id', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    return inActiveOrganisation(
      app.db,
      auth,
      'deliverability:read',
      async ({ tx, organisationId }) => {
        const [row] = await tx
          .select()
          .from(sendingDomains)
          .where(and(eq(sendingDomains.organisationId, organisationId), eq(sendingDomains.id, id)));
        if (!row) throw notFound('Sending domain not found.');
        return view(row);
      },
    );
  });

  app.post('/api/sending-domains', manageLimit, async (request, reply) => {
    const auth = await requireAuth(request);
    const { domain } = parseInput(sendingDomainCreateSchema, request.body);
    // Generated before the transaction: it takes a few hundred milliseconds.
    const key = await generateDkimKey();
    const row = await inActiveOrganisation(
      app.db,
      auth,
      'deliverability:manage',
      async ({ tx, organisationId }) => {
        await lockForLimit(tx, organisationId, 'sending_domains');
        const [{ n } = { n: 0 }] = await tx
          .select({ n: count() })
          .from(sendingDomains)
          .where(eq(sendingDomains.organisationId, organisationId));
        if (n >= SENDING_DOMAIN_LIMITS.perOrganisation) {
          throw new AppError(
            409,
            'LIMIT_REACHED',
            `An organisation can have up to ${SENDING_DOMAIN_LIMITS.perOrganisation} sending domains.`,
          );
        }
        const taken = await tx.execute<{ taken: boolean }>(
          sql`select app_sending_domain_taken(${domain}, ${organisationId}) as taken`,
        );
        if (taken.rows[0]?.taken) {
          throw new AppError(
            409,
            'DOMAIN_IN_USE',
            'Another Mailora organisation already sends from this domain.',
          );
        }
        const id = randomUUID();
        const now = new Date();
        let inserted: SendingDomainRow | undefined;
        try {
          [inserted] = await tx
            .insert(sendingDomains)
            .values({
              id,
              organisationId,
              domain,
              dkimSelector: key.selector,
              dkimPublicKey: key.publicKey,
              dkimPrivateKeyEnc: box.seal(key.privateKeyPem, dkimKeyContext(organisationId, id)),
              checkRequestedAt: now,
              createdByUserId: auth.user.id,
            })
            .returning();
        } catch (err) {
          if (isUniqueViolation(err)) {
            throw new AppError(409, 'DOMAIN_EXISTS', 'This domain is already added.');
          }
          throw err;
        }
        const job: DomainCheckJob = { organisationId, domainId: id };
        await app.jobs.send(QUEUES.domainCheck.name, job, {
          singletonKey: id,
          db: transactionExecutor(tx),
        });
        await recordAudit(tx, {
          organisationId,
          actorUserId: auth.user.id,
          action: 'sending_domain.created',
          targetType: 'sending_domain',
          targetId: id,
          metadata: { domain },
          ipAddress: clientMeta(request).ipAddress,
        });
        return inserted!;
      },
    );
    reply.code(201);
    return view(row);
  });

  /** Look the records up again now (the page refreshes until the check has run). */
  app.post('/api/sending-domains/:id/check', manageLimit, async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    return inActiveOrganisation(
      app.db,
      auth,
      'deliverability:manage',
      async ({ tx, organisationId }) => {
        const [row] = await tx
          .update(sendingDomains)
          .set({ checkRequestedAt: new Date() })
          .where(and(eq(sendingDomains.organisationId, organisationId), eq(sendingDomains.id, id)))
          .returning();
        if (!row) throw notFound('Sending domain not found.');
        const job: DomainCheckJob = { organisationId, domainId: id };
        await app.jobs.send(QUEUES.domainCheck.name, job, {
          singletonKey: id,
          db: transactionExecutor(tx),
        });
        return view(row);
      },
    );
  });

  app.delete('/api/sending-domains/:id', manageLimit, async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    await inActiveOrganisation(
      app.db,
      auth,
      'deliverability:manage',
      async ({ tx, organisationId }) => {
        const [row] = await tx
          .select()
          .from(sendingDomains)
          .where(and(eq(sendingDomains.organisationId, organisationId), eq(sendingDomains.id, id)))
          .for('update');
        if (!row) throw notFound('Sending domain not found.');
        // Campaigns on their way out from this domain (or a subdomain) need it.
        const [inUse] = await tx
          .select({ n: count() })
          .from(campaigns)
          .where(
            and(
              eq(campaigns.organisationId, organisationId),
              sql`${campaigns.status} in ('scheduled', 'queued', 'sending', 'paused')`,
              sql`(lower(split_part(${campaigns.fromEmail}, '@', 2)) = ${row.domain}
                 or lower(split_part(${campaigns.fromEmail}, '@', 2)) like ${`%.${row.domain}`})`,
            ),
          );
        if ((inUse?.n ?? 0) > 0) {
          throw new AppError(
            409,
            'DOMAIN_IN_USE_BY_CAMPAIGNS',
            'Campaigns that are scheduled or sending use this domain. Cancel them or let them finish first.',
          );
        }
        await tx
          .delete(sendingDomains)
          .where(and(eq(sendingDomains.organisationId, organisationId), eq(sendingDomains.id, id)));
        const job: DomainRemoveJob = { domain: row.domain, selector: row.dkimSelector };
        await app.jobs.send(QUEUES.domainRemove.name, job, { db: transactionExecutor(tx) });
        await recordAudit(tx, {
          organisationId,
          actorUserId: auth.user.id,
          action: 'sending_domain.deleted',
          targetType: 'sending_domain',
          targetId: id,
          metadata: { domain: row.domain },
          ipAddress: clientMeta(request).ipAddress,
        });
      },
    );
    reply.code(204);
  });
}
