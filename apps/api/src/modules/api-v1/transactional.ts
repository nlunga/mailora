/**
 * Transactional emails through the API (ADR-0028): send one started
 * transactional email to one address, with its data, and read what happened.
 *
 * - The address becomes a contact if it is not one yet (no audience, no
 *   subscription); bounced, complained and suppressed addresses are skipped
 *   when the message is sent, as for every email.
 * - Each message counts towards the plan's monthly emails.
 * - An idempotency key makes a retried request return the first message.
 */
import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  transactionalSendSchema,
  type RecipientFailure,
  type RecipientStatus,
  type TransactionalMessage,
} from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import { wakeDelivery } from '../../jobs/wake.js';
import { AppError, notFound, parseInput } from '../../lib/errors.js';
import { planLimitError } from '../billing/entitlements.js';
import { emailsLeft } from '../billing/usage.js';
import { createContact } from '../contacts/operations.js';
import { inApiScope } from './plugin.js';

const idParams = z.object({ id: z.uuid() });
const messageParams = z.object({ messageId: z.string().regex(/^[1-9][0-9]{0,17}$/) });

type MessageRow = {
  id: string;
  /** The contact's address now; null once the contact is deleted. */
  to: string | null;
  status: RecipientStatus;
  failure: RecipientFailure | null;
  created_at: Date;
  sent_at: Date | null;
  delivered_at: Date | null;
  bounced_at: Date | null;
  complained_at: Date | null;
  opened_at: Date | null;
  clicked_at: Date | null;
};

const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);

function message(row: MessageRow): TransactionalMessage {
  return {
    id: String(row.id),
    status: row.status,
    failure: row.failure,
    createdAt: new Date(row.created_at).toISOString(),
    sentAt: iso(row.sent_at),
    deliveredAt: iso(row.delivered_at),
    bouncedAt: iso(row.bounced_at),
    complainedAt: iso(row.complained_at),
    // People, not privacy proxies or link scanners (ADR-0012).
    openedAt: iso(row.opened_at),
    clickedAt: iso(row.clicked_at),
  };
}

const MESSAGE_COLUMNS = sql`
  r.id, (select c.email from contacts c where c.organisation_id = r.organisation_id and c.id = r.contact_id) as "to",
  r.status, r.failure, r.created_at, r.sent_at, r.delivered_at, r.bounced_at,
  r.complained_at, r.human_opened_at as opened_at, r.human_clicked_at as clicked_at`;

async function findMessage(
  tx: Transaction,
  organisationId: string,
  where: ReturnType<typeof sql>,
): Promise<MessageRow | undefined> {
  return (
    await tx.execute<MessageRow>(sql`
      select ${MESSAGE_COLUMNS}
      from campaign_recipients r
      join campaigns k on k.organisation_id = r.organisation_id and k.id = r.campaign_id
      where r.organisation_id = ${organisationId} and r.transactional
        and k.kind = 'transactional' and ${where}`)
  ).rows[0];
}

export async function apiV1TransactionalRoutes(app: FastifyInstance): Promise<void> {
  app.post('/api/v1/transactional/:id/send', async (request, reply) => {
    const { id } = parseInput(idParams, request.params);
    const input = parseInput(transactionalSendSchema, request.body);
    const result = await inApiScope(
      app,
      request,
      'transactional:send',
      async ({ tx, organisationId, ctx }) => {
        // A share lock: requests run side by side, and a pause, cancel or
        // resume (which lock the row for update) waits for them, and they for it.
        const [campaign] = (
          await tx.execute<{ status: string; data_fields: string[] }>(sql`
            select status, data_fields from campaigns
            where organisation_id = ${organisationId} and id = ${id} and kind = 'transactional'
            for share`)
        ).rows;
        if (!campaign) throw notFound('Transactional email not found.');
        // A repeat of an earlier request: the first message, nothing sent,
        // whatever happened to the email since.
        if (input.idempotencyKey) {
          await tx.execute(sql`
            select pg_advisory_xact_lock(
              hashtextextended(${`tx-idem:${id}:${input.idempotencyKey}`}, 0))`);
          const earlier = await findMessage(
            tx,
            organisationId,
            sql`r.campaign_id = ${id} and r.idempotency_key = ${input.idempotencyKey}`,
          );
          if (earlier) {
            // The key names one email to one address: reused for another
            // address, it is a mistake, not a retry.
            if (earlier.to !== null && earlier.to !== input.to) {
              throw new AppError(
                409,
                'IDEMPOTENCY_KEY_REUSED',
                'This idempotency key was already used for another address. Use a new key for each email.',
              );
            }
            return { message: message(earlier), duplicate: true };
          }
        }
        if (campaign.status !== 'sending' && campaign.status !== 'paused') {
          throw new AppError(
            409,
            'TRANSACTIONAL_NOT_LIVE',
            campaign.status === 'draft'
              ? 'This transactional email has not been started. Start it in Mailora first.'
              : 'This transactional email no longer sends.',
          );
        }
        const unknown = Object.keys(input.data).filter((k) => !campaign.data_fields.includes(k));
        if (unknown.length > 0) {
          throw new AppError(
            400,
            'VALIDATION_FAILED',
            `This email has no data field ${unknown.map((k) => `"${k}"`).join(', ')}.`,
            Object.fromEntries(unknown.map((k) => [`data.${k}`, ['Not a field of this email']])),
          );
        }
        // The plan's monthly emails (ADR-0016): delivery counts each when sent,
        // so messages still waiting count too. Otherwise a burst would be
        // accepted, then wait, data and all, until next month.
        const quota = await emailsLeft(tx, organisationId);
        if (Number.isFinite(quota.left)) {
          const [waiting] = (
            await tx.execute<{ n: number }>(sql`
              select count(*)::int as n from campaign_recipients
              where organisation_id = ${organisationId} and transactional
                and status in ('pending', 'sending')`)
          ).rows;
          if (quota.left - (waiting?.n ?? 0) < 1) {
            throw planLimitError('monthlyEmails', quota.limit ?? 0, quota.plan);
          }
        }
        // The address, as a contact: two requests for a new address take turns.
        await tx.execute(sql`
          select pg_advisory_xact_lock(
            hashtextextended(${`contact-email:${organisationId}:${input.to}`}, 0))`);
        const [existing] = (
          await tx.execute<{ id: string }>(sql`
            select id from contacts
            where organisation_id = ${organisationId} and email = ${input.to}`)
        ).rows;
        const contactId =
          existing?.id ??
          (await createContact(
            tx,
            ctx,
            {
              email: input.to,
              firstName: input.firstName ?? null,
              lastName: input.lastName ?? null,
              attributes: {},
              tagIds: [],
              subscriptions: [],
            },
            'api',
          ));
        const [row] = (
          await tx.execute<MessageRow>(sql`
            insert into campaign_recipients
              (organisation_id, campaign_id, contact_id, transactional, data, idempotency_key)
            values (${organisationId}, ${id}, ${contactId}, true,
                    ${JSON.stringify(input.data)}::jsonb, ${input.idempotencyKey ?? null})
            returning id, null::text as "to", status, failure, created_at, sent_at, delivered_at,
                      bounced_at, complained_at, human_opened_at as opened_at,
                      human_clicked_at as clicked_at`)
        ).rows;
        // A paused email keeps its requests until it is resumed. A live one is
        // woken now, even if its next run waits for another message's retry.
        if (campaign.status === 'sending') {
          await wakeDelivery(app.jobs, tx, organisationId, id);
        }
        return { message: message(row!), duplicate: false };
      },
    );
    reply.code(result.duplicate ? 200 : 202);
    return { ...result.message, duplicate: result.duplicate };
  });

  app.get('/api/v1/transactional/messages/:messageId', async (request) => {
    const { messageId } = parseInput(messageParams, request.params);
    return inApiScope(app, request, 'transactional:send', async ({ tx, organisationId }) => {
      const row = await findMessage(tx, organisationId, sql`r.id = ${messageId}::bigint`);
      if (!row) throw notFound('Message not found.');
      return message(row);
    });
  });
}
