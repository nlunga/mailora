/**
 * Sending domains (ADR-0011). Reading needs `deliverability:read`; adding,
 * checking, removing and rotating the DKIM key (ADR-0035) need
 * `deliverability:manage` (owners and admins).
 */
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, asc, count, eq, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  SENDING_DOMAIN_LIMITS,
  sendingDomainCreateSchema,
  trackingHostSchema,
  type SendingDomain,
} from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import { campaigns, sendingDomains } from '../../db/schema/index.js';
import { dkimKeyContext, generateDkimKey } from '../../delivery/dkim.js';
import { QUEUES, type DomainCheckJob, type DomainRemoveJob } from '../../jobs/queue.js';
import { transactionExecutor } from '../../jobs/tx-executor.js';
import { recordAudit } from '../../lib/audit.js';
import { AppError, isUniqueViolation, notFound, parseInput } from '../../lib/errors.js';
import { clientMeta, requireAuth, userRateLimitKey } from '../../lib/http.js';
import { inActiveOrganisation } from '../../lib/organisation-scope.js';
import { secretBoxFromConfig } from '../../lib/secret-box.js';
import { lockForLimit } from '../contacts/service.js';
import { PREVIOUS_DKIM_KEEP_MS, domainView, type SendingDomainRow } from './service.js';

const idParams = z.object({ id: z.uuid() });

/** Adding generates an RSA key (CPU); checking does DNS lookups: a human pace. */
const manageLimit = {
  config: { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: userRateLimitKey } },
};

/**
 * The row, locked for a rotation change. A domain check may hold it while it
 * talks to the provider: wait at most 3 seconds, then ask to try again.
 */
async function lockForRotation(tx: Transaction, scope: SQL | undefined) {
  await tx.execute(sql`set local lock_timeout = '3s'`);
  try {
    const [row] = await tx.select().from(sendingDomains).where(scope).for('update');
    return row;
  } catch (err) {
    const code =
      (err as { code?: string; cause?: { code?: string } }).cause?.code ??
      (err as { code?: string }).code;
    if (code === '55P03') {
      throw new AppError(
        409,
        'DOMAIN_BUSY',
        'Mailora is checking this domain right now. Try again in a minute.',
      );
    }
    throw err;
  }
}

export async function sendingDomainRoutes(app: FastifyInstance): Promise<void> {
  const box = secretBoxFromConfig(app.config);
  /** The permission alone (a refusal is the usual 403), before costly work. */
  const requireManage = (auth: Awaited<ReturnType<typeof requireAuth>>) =>
    inActiveOrganisation(app.db, auth, 'deliverability:manage', async () => undefined);
  const trackingTarget = new URL(app.config.APP_ORIGIN).hostname;
  const view = (row: SendingDomainRow): SendingDomain =>
    domainView(row, { spfInclude: app.config.SENDING_SPF_INCLUDE, trackingTarget });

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
    // Generated before the transaction: it takes a few hundred milliseconds,
    // so only for members who may add domains (AUD-591).
    await requireManage(auth);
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
        const job: DomainRemoveJob = {
          domain: row.domain,
          selector: row.dkimSelector,
          otherSelectors: [row.dkimNextSelector, row.dkimPreviousSelector].filter(
            (s): s is string => !!s,
          ),
        };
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

  /** Set or change the custom tracking domain (ADR-0037): `<label>.<domain>`. */
  app.put('/api/sending-domains/:id/tracking-host', manageLimit, async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const { label } = parseInput(trackingHostSchema, request.body);
    return inActiveOrganisation(
      app.db,
      auth,
      'deliverability:manage',
      async ({ tx, organisationId }) => {
        const scope = and(
          eq(sendingDomains.organisationId, organisationId),
          eq(sendingDomains.id, id),
        );
        const current = await lockForRotation(tx, scope);
        if (!current) throw notFound('Sending domain not found.');
        // Mailora asks for a certificate for this name: only once DKIM proves control.
        if (current.dkimStatus !== 'verified') {
          throw new AppError(409, 'DKIM_NOT_VERIFIED', 'Publish the DKIM record first.');
        }
        const host = `${label}.${current.domain}`;
        if (host.length > 253 || host === trackingTarget) {
          throw new AppError(400, 'VALIDATION_ERROR', 'Check the highlighted fields.', {
            label: ['Choose another name'],
          });
        }
        if (current.trackingHost === host) return view(current);
        const now = new Date();
        const [row] = await tx
          .update(sendingDomains)
          .set({
            trackingHost: host,
            trackingStatus: 'unchecked',
            trackingRequestedAt: now,
            checkRequestedAt: now,
            updatedAt: now,
          })
          .where(scope)
          .returning();
        const job: DomainCheckJob = { organisationId, domainId: id };
        await app.jobs.send(QUEUES.domainCheck.name, job, {
          singletonKey: id,
          db: transactionExecutor(tx),
        });
        await recordAudit(tx, {
          organisationId,
          actorUserId: auth.user.id,
          action: 'sending_domain.tracking_set',
          targetType: 'sending_domain',
          targetId: id,
          metadata: { domain: current.domain, host, previousHost: current.trackingHost },
          ipAddress: clientMeta(request).ipAddress,
        });
        return view(row!);
      },
    );
  });

  /** Back to Mailora's own address for new emails; links already sent keep working. */
  app.delete('/api/sending-domains/:id/tracking-host', manageLimit, async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    return inActiveOrganisation(
      app.db,
      auth,
      'deliverability:manage',
      async ({ tx, organisationId }) => {
        const scope = and(
          eq(sendingDomains.organisationId, organisationId),
          eq(sendingDomains.id, id),
        );
        const current = await lockForRotation(tx, scope);
        if (!current) throw notFound('Sending domain not found.');
        if (!current.trackingHost) return view(current);
        const [row] = await tx
          .update(sendingDomains)
          .set({
            trackingHost: null,
            trackingStatus: null,
            trackingRequestedAt: null,
            updatedAt: new Date(),
          })
          .where(scope)
          .returning();
        await recordAudit(tx, {
          organisationId,
          actorUserId: auth.user.id,
          action: 'sending_domain.tracking_removed',
          targetType: 'sending_domain',
          targetId: id,
          metadata: { domain: current.domain, host: current.trackingHost },
          ipAddress: clientMeta(request).ipAddress,
        });
        return view(row!);
      },
    );
  });

  /**
   * Start a DKIM key rotation (ADR-0035): a second key whose record the
   * customer publishes beside the current one. The domain switches to it once
   * a check finds the record; until then mail is signed with the current key.
   */
  app.post('/api/sending-domains/:id/dkim-rotation', manageLimit, async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    // Generated before the transaction: it takes a few hundred milliseconds,
    // so only for members who may manage domains (AUD-591).
    await requireManage(auth);
    let key = await generateDkimKey();
    const row = await inActiveOrganisation(
      app.db,
      auth,
      'deliverability:manage',
      async ({ tx, organisationId }) => {
        const scope = and(
          eq(sendingDomains.organisationId, organisationId),
          eq(sendingDomains.id, id),
        );
        const current = await lockForRotation(tx, scope);
        if (!current) throw notFound('Sending domain not found.');
        if (current.dkimNextSelector) {
          throw new AppError(
            409,
            'DKIM_ROTATION_IN_PROGRESS',
            'A new DKIM key is already waiting to be published.',
          );
        }
        if (current.dkimStatus !== 'verified') {
          throw new AppError(
            409,
            'DKIM_NOT_VERIFIED',
            'Publish the current DKIM record first. A domain that is not verified yet can be removed and added again instead.',
          );
        }
        // One rotation at a time: the old record of the last one is listed for
        // removal for a week, and a second switch would forget it.
        if (
          current.dkimRotatedAt &&
          Date.now() - current.dkimRotatedAt.getTime() < PREVIOUS_DKIM_KEEP_MS
        ) {
          throw new AppError(
            409,
            'DKIM_ROTATED_RECENTLY',
            'This domain switched to a new DKIM key less than a week ago. Remove the old record once the page says so, then rotate again.',
          );
        }
        // A new selector, never one of the domain's own (a 1 in 4 billion chance).
        while ([current.dkimSelector, current.dkimPreviousSelector].includes(key.selector)) {
          key = await generateDkimKey();
        }
        const now = new Date();
        const [updated] = await tx
          .update(sendingDomains)
          .set({
            dkimNextSelector: key.selector,
            dkimNextPublicKey: key.publicKey,
            dkimNextPrivateKeyEnc: box.seal(key.privateKeyPem, dkimKeyContext(organisationId, id)),
            dkimNextStatus: 'unchecked',
            dkimRotationRequestedAt: now,
            checkRequestedAt: now,
            updatedAt: now,
          })
          .where(scope)
          .returning();
        const job: DomainCheckJob = { organisationId, domainId: id };
        await app.jobs.send(QUEUES.domainCheck.name, job, {
          singletonKey: id,
          db: transactionExecutor(tx),
        });
        await recordAudit(tx, {
          organisationId,
          actorUserId: auth.user.id,
          action: 'sending_domain.dkim_rotation_started',
          targetType: 'sending_domain',
          targetId: id,
          metadata: { domain: current.domain, selector: key.selector },
          ipAddress: clientMeta(request).ipAddress,
        });
        return updated!;
      },
    );
    reply.code(201);
    return view(row);
  });

  /** Cancel a rotation that has not switched yet: its key is discarded. */
  app.delete('/api/sending-domains/:id/dkim-rotation', manageLimit, async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    return inActiveOrganisation(
      app.db,
      auth,
      'deliverability:manage',
      async ({ tx, organisationId }) => {
        const scope = and(
          eq(sendingDomains.organisationId, organisationId),
          eq(sendingDomains.id, id),
        );
        // The lock the switch takes too: a cancel and a switch never cross.
        const current = await lockForRotation(tx, scope);
        if (!current) throw notFound('Sending domain not found.');
        if (!current.dkimNextSelector) {
          throw new AppError(409, 'NO_DKIM_ROTATION', 'No DKIM key rotation is in progress.');
        }
        // Once found, the provider may already hold the new key (a switch whose
        // database write failed): forgetting its selector would make the
        // identity look like someone else's.
        if (current.dkimNextStatus === 'verified') {
          throw new AppError(
            409,
            'DKIM_ROTATION_SWITCHING',
            'The new DKIM record has been found and Mailora is switching to it, so the rotation can no longer be cancelled.',
          );
        }
        const [updated] = await tx
          .update(sendingDomains)
          .set({
            dkimNextSelector: null,
            dkimNextPublicKey: null,
            dkimNextPrivateKeyEnc: null,
            dkimNextStatus: null,
            dkimRotationRequestedAt: null,
            updatedAt: new Date(),
          })
          .where(scope)
          .returning();
        await recordAudit(tx, {
          organisationId,
          actorUserId: auth.user.id,
          action: 'sending_domain.dkim_rotation_cancelled',
          targetType: 'sending_domain',
          targetId: id,
          metadata: { domain: current.domain, selector: current.dkimNextSelector },
          ipAddress: clientMeta(request).ipAddress,
        });
        return view(updated!);
      },
    );
  });
}
