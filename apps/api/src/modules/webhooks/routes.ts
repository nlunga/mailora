/**
 * Outbound webhook endpoints (ADR-0015): the team's routes. Secrets are
 * sealed with DATA_ENCRYPTION_KEY and shown once, at creation or rotation.
 * The API never calls endpoints itself: "Send test" and "Resend" queue a
 * delivery for the worker, which applies the SSRF rules on every send.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { assertRoomFor } from '../billing/entitlements.js';
import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  INTEGRATION_LIMITS,
  hasPermission,
  webhookEndpointInputSchema,
  type Page,
  type WebhookDeliveryDetail,
  type WebhookDeliverySummary,
  type WebhookEndpointSecret,
  type WebhookEndpointSummary,
  type WebhookEvent,
} from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import { recordAudit } from '../../lib/audit.js';
import { AppError, forbidden, notFound, parseInput } from '../../lib/errors.js';
import { clientMeta, requireAuth, userRateLimitKey } from '../../lib/http.js';
import { inActiveOrganisation } from '../../lib/organisation-scope.js';
import { createSecretBox } from '../../lib/secret-box.js';
import { webhookUrlProblem } from '../automations/webhook.js';
import { lockForLimit } from '../contacts/service.js';
import { decodeIdCursor, encodeIdCursor } from '../integrations/keys.js';
import { WEBHOOK_ENDPOINT_CONTEXT, webhookPayload } from './emit.js';

/** Nothing is queued for an endpoint that is off (AUD-241). */
const endpointOff = () =>
  new AppError(409, 'WEBHOOK_DISABLED', 'This webhook is off. Turn it on first.');

/** `whsec_` + 32 random bytes, hex. */
const newSecret = () => `whsec_${randomBytes(32).toString('hex')}`;

const iso = (v: Date | string | null) => (v ? new Date(v).toISOString() : null);

type EndpointRow = {
  id: string;
  url: string;
  description: string | null;
  events: WebhookEvent[];
  status: 'active' | 'disabled';
  disabled_reason: string | null;
  consecutive_failures: number;
  last_success_at: Date | null;
  created_at: Date;
  succeeded: number;
  failed: number;
  pending: number;
  capped: boolean;
};

const toSummary = (r: EndpointRow): WebhookEndpointSummary => ({
  id: r.id,
  url: r.url,
  description: r.description,
  events: r.events,
  status: r.status,
  disabledReason: r.disabled_reason,
  consecutiveFailures: r.consecutive_failures,
  lastSuccessAt: iso(r.last_success_at),
  createdAt: iso(r.created_at)!,
  recent: { succeeded: r.succeeded, failed: r.failed, pending: r.pending, capped: r.capped },
});

/** Recent deliveries counted per endpoint on the list. */
const RECENT_CAP = 10_000;

async function loadEndpoints(tx: Transaction, organisationId: string, id?: string) {
  return (
    await tx.execute<EndpointRow>(sql`
      select e.id, e.url, e.description, e.events, e.status, e.disabled_reason,
             e.consecutive_failures, e.last_success_at, e.created_at,
             coalesce(d.succeeded, 0) as succeeded, coalesce(d.failed, 0) as failed,
             coalesce(d.pending, 0) as pending, coalesce(d.total, 0) > ${RECENT_CAP} as capped
      from webhook_endpoints e
      left join lateral (
        -- A bounded range scan of the last 24 hours (AUD-248).
        select count(*) filter (where status = 'succeeded')::int as succeeded,
               count(*) filter (where status = 'failed')::int as failed,
               count(*) filter (where status = 'pending')::int as pending,
               count(*)::int as total
        from (
          select status from webhook_deliveries
          where organisation_id = e.organisation_id and endpoint_id = e.id
            and created_at > now() - interval '24 hours'
          limit ${RECENT_CAP + 1}
        ) recent
      ) d on true
      where e.organisation_id = ${organisationId} ${id ? sql`and e.id = ${id}` : sql``}
      order by e.created_at`)
  ).rows;
}

function checkUrl(url: string): void {
  const problem = webhookUrlProblem(url);
  if (problem) throw new AppError(400, 'VALIDATION_FAILED', problem, { url: [problem] });
}

type DeliveryRow = {
  id: number;
  event_id: string;
  event_type: WebhookDeliverySummary['eventType'];
  status: WebhookDeliverySummary['status'];
  attempts: number;
  response_status: number | null;
  error: string | null;
  duration_ms: number | null;
  created_at: Date;
  next_attempt_at: Date | null;
  delivered_at: Date | null;
  payload?: unknown;
};

const toDelivery = (r: DeliveryRow): WebhookDeliverySummary => ({
  id: Number(r.id),
  eventId: r.event_id,
  eventType: r.event_type,
  status: r.status,
  attempts: r.attempts,
  responseStatus: r.response_status,
  error: r.error,
  durationMs: r.duration_ms,
  createdAt: iso(r.created_at)!,
  nextAttemptAt: iso(r.next_attempt_at),
  deliveredAt: iso(r.delivered_at),
});

const idParams = z.object({ id: z.uuid() });
const deliveryParams = z.object({ id: z.uuid(), deliveryId: z.coerce.number().int().positive() });
const deliveryQuery = z.object({
  cursor: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  status: z.enum(['pending', 'succeeded', 'failed']).optional(),
});

export async function webhookEndpointRoutes(app: FastifyInstance): Promise<void> {
  const secretBox = createSecretBox(app.config.DATA_ENCRYPTION_KEY);
  const writeLimit = { max: 30, timeWindow: '1 minute', keyGenerator: userRateLimitKey };
  const manage = <T>(
    request: Parameters<typeof requireAuth>[0],
    fn: (s: { tx: Transaction; organisationId: string; userId: string }) => Promise<T>,
  ) =>
    requireAuth(request).then((auth) =>
      inActiveOrganisation(app.db, auth, 'integrations:manage', fn),
    );
  const audit = (
    tx: Transaction,
    request: Parameters<typeof requireAuth>[0],
    s: { organisationId: string; userId: string },
    action: string,
    id: string,
    metadata: Record<string, unknown> = {},
  ) =>
    recordAudit(tx, {
      organisationId: s.organisationId,
      actorUserId: s.userId,
      action,
      targetType: 'webhook_endpoint',
      targetId: id,
      metadata,
      ipAddress: clientMeta(request).ipAddress,
    });

  app.get('/api/integrations/webhooks', async (request): Promise<WebhookEndpointSummary[]> => {
    const auth = await requireAuth(request);
    return inActiveOrganisation(app.db, auth, 'integrations:read', async ({ tx, organisationId }) =>
      (await loadEndpoints(tx, organisationId)).map(toSummary),
    );
  });

  app.post(
    '/api/integrations/webhooks',
    { config: { rateLimit: writeLimit } },
    async (request, reply): Promise<WebhookEndpointSecret> => {
      // The body is checked after the session and role (AUD-371).
      const result = await manage(request, async (s) => {
        const input = parseInput(webhookEndpointInputSchema, request.body);
        checkUrl(input.url);
        const { tx, organisationId } = s;
        await lockForLimit(tx, organisationId, 'webhook_endpoints');
        const [{ n } = { n: 0 }] = (
          await tx.execute<{ n: number }>(sql`
            select count(*)::int as n from webhook_endpoints where organisation_id = ${organisationId}`)
        ).rows;
        if (n >= INTEGRATION_LIMITS.webhookEndpoints) {
          throw new AppError(
            409,
            'LIMIT_REACHED',
            `An organisation can have at most ${INTEGRATION_LIMITS.webhookEndpoints} webhook endpoints.`,
          );
        }
        await assertRoomFor(tx, organisationId, 'integrations');
        const id = randomUUID();
        const secret = newSecret();
        await tx.execute(sql`
          insert into webhook_endpoints
            (id, organisation_id, url, description, events, secret_enc, created_by_user_id)
          values (${id}, ${organisationId}, ${input.url}, ${input.description},
                  ${`{${input.events.join(',')}}`}::text[],
                  ${secretBox.seal(secret, WEBHOOK_ENDPOINT_CONTEXT(organisationId, id))}, ${s.userId})`);
        await audit(tx, request, s, 'webhook.created', id, {
          host: new URL(input.url).host,
          events: input.events,
        });
        const [row] = await loadEndpoints(tx, organisationId, id);
        return { endpoint: toSummary(row!), secret };
      });
      reply.code(201).header('cache-control', 'no-store');
      return result;
    },
  );

  app.put(
    '/api/integrations/webhooks/:id',
    { config: { rateLimit: writeLimit } },
    async (request): Promise<WebhookEndpointSummary> => {
      const { id } = parseInput(idParams, request.params);
      return manage(request, async (s) => {
        const input = parseInput(webhookEndpointInputSchema, request.body);
        checkUrl(input.url);
        const updated = await s.tx.execute(sql`
          update webhook_endpoints
          set url = ${input.url}, description = ${input.description},
              events = ${`{${input.events.join(',')}}`}::text[], updated_at = now()
          where organisation_id = ${s.organisationId} and id = ${id}`);
        if (updated.rowCount === 0) throw notFound('Webhook endpoint not found.');
        await audit(s.tx, request, s, 'webhook.updated', id, {
          host: new URL(input.url).host,
          events: input.events,
        });
        const [row] = await loadEndpoints(s.tx, s.organisationId, id);
        return toSummary(row!);
      });
    },
  );

  app.delete('/api/integrations/webhooks/:id', async (request, reply) => {
    const { id } = parseInput(idParams, request.params);
    await manage(request, async (s) => {
      const gone = await s.tx.execute(sql`
        delete from webhook_endpoints where organisation_id = ${s.organisationId} and id = ${id}`);
      if (gone.rowCount === 0) throw notFound('Webhook endpoint not found.');
      await audit(s.tx, request, s, 'webhook.deleted', id);
    });
    return reply.code(204).send();
  });

  app.post(
    '/api/integrations/webhooks/:id/rotate-secret',
    { config: { rateLimit: writeLimit } },
    async (request, reply): Promise<WebhookEndpointSecret> => {
      const { id } = parseInput(idParams, request.params);
      const result = await manage(request, async (s) => {
        const secret = newSecret();
        const updated = await s.tx.execute(sql`
          update webhook_endpoints
          set secret_enc = ${secretBox.seal(secret, WEBHOOK_ENDPOINT_CONTEXT(s.organisationId, id))},
              updated_at = now()
          where organisation_id = ${s.organisationId} and id = ${id}`);
        if (updated.rowCount === 0) throw notFound('Webhook endpoint not found.');
        await audit(s.tx, request, s, 'webhook.secret_rotated', id);
        const [row] = await loadEndpoints(s.tx, s.organisationId, id);
        return { endpoint: toSummary(row!), secret };
      });
      reply.header('cache-control', 'no-store');
      return result;
    },
  );

  for (const action of ['enable', 'disable'] as const) {
    app.post(
      `/api/integrations/webhooks/:id/${action}`,
      { config: { rateLimit: writeLimit } },
      async (request): Promise<WebhookEndpointSummary> => {
        const { id } = parseInput(idParams, request.params);
        return manage(request, async (s) => {
          const updated = await s.tx.execute(sql`
            update webhook_endpoints
            set status = ${action === 'enable' ? 'active' : 'disabled'},
                disabled_reason = ${action === 'enable' ? null : 'Turned off by a team member.'},
                consecutive_failures = 0, updated_at = now()
            where organisation_id = ${s.organisationId} and id = ${id}`);
          if (updated.rowCount === 0) throw notFound('Webhook endpoint not found.');
          if (action === 'disable') {
            // As when it turns off by itself: nothing waits to be sent later
            // (stale events, payloads kept past retention, AUD-241).
            await s.tx.execute(sql`
              update webhook_deliveries
              set status = 'failed', next_attempt_at = null,
                  error = 'Not sent: the endpoint was turned off.'
              where id in (
                -- In id order, like contact erasure, so the two never deadlock.
                select id from webhook_deliveries
                where organisation_id = ${s.organisationId} and endpoint_id = ${id}
                  and status = 'pending'
                order by id
                for update)`);
          }
          await audit(s.tx, request, s, `webhook.${action}d`, id);
          const [row] = await loadEndpoints(s.tx, s.organisationId, id);
          return toSummary(row!);
        });
      },
    );
  }

  app.post(
    '/api/integrations/webhooks/:id/test',
    { config: { rateLimit: { ...writeLimit, max: 10 } } },
    async (request, reply): Promise<WebhookDeliverySummary> => {
      const { id } = parseInput(idParams, request.params);
      const delivery = await manage(request, async (s) => {
        const [endpoint] = await loadEndpoints(s.tx, s.organisationId, id);
        if (!endpoint) throw notFound('Webhook endpoint not found.');
        if (endpoint.status !== 'active') throw endpointOff();
        const payload = webhookPayload(s.organisationId, {
          type: 'ping',
          data: { message: 'A test from Mailora.' },
        });
        const [row] = (
          await s.tx.execute<DeliveryRow>(sql`
            insert into webhook_deliveries
              (organisation_id, endpoint_id, event_id, event_type, payload)
            values (${s.organisationId}, ${id}, ${payload.id}, 'ping', ${JSON.stringify(payload)}::jsonb)
            returning *`)
        ).rows;
        return toDelivery(row!);
      });
      reply.code(202);
      return delivery;
    },
  );

  app.get(
    '/api/integrations/webhooks/:id/deliveries',
    async (request): Promise<Page<WebhookDeliverySummary>> => {
      const { id } = parseInput(idParams, request.params);
      const q = parseInput(deliveryQuery, request.query);
      const auth = await requireAuth(request);
      return inActiveOrganisation(
        app.db,
        auth,
        'integrations:read',
        async ({ tx, organisationId }) => {
          // Not found, like every other route, for another organisation's endpoint.
          const [endpoint] = await loadEndpoints(tx, organisationId, id);
          if (!endpoint) throw notFound('Webhook endpoint not found.');
          const after = q.cursor ? decodeIdCursor(q.cursor) : null;
          const rows = (
            await tx.execute<DeliveryRow>(sql`
              select id, event_id, event_type, status, attempts, response_status, error,
                     duration_ms, created_at, next_attempt_at, delivered_at
              from webhook_deliveries
              where organisation_id = ${organisationId} and endpoint_id = ${id}
                ${q.status ? sql`and status = ${q.status}` : sql``}
                ${after ? sql`and id < ${after}` : sql``}
              order by id desc
              limit ${q.limit + 1}`)
          ).rows;
          const page = rows.slice(0, q.limit);
          const last = page.at(-1);
          return {
            items: page.map(toDelivery),
            nextCursor: rows.length > q.limit && last ? encodeIdCursor(Number(last.id)) : null,
          };
        },
      );
    },
  );

  // The payload holds contact details: it needs contacts:read as well.
  app.get(
    '/api/integrations/webhooks/:id/deliveries/:deliveryId',
    async (request): Promise<WebhookDeliveryDetail> => {
      const { id, deliveryId } = parseInput(deliveryParams, request.params);
      const auth = await requireAuth(request);
      return inActiveOrganisation(
        app.db,
        auth,
        'integrations:read',
        async ({ tx, organisationId, role }) => {
          if (!hasPermission(role, 'contacts:read')) {
            throw forbidden();
          }
          const [row] = (
            await tx.execute<DeliveryRow>(sql`
              select * from webhook_deliveries
              where organisation_id = ${organisationId} and endpoint_id = ${id}
                and id = ${deliveryId}`)
          ).rows;
          if (!row) throw notFound('Delivery not found.');
          return { ...toDelivery(row), payload: row.payload };
        },
      );
    },
  );

  app.post(
    '/api/integrations/webhooks/:id/deliveries/:deliveryId/resend',
    { config: { rateLimit: writeLimit } },
    async (request, reply): Promise<WebhookDeliverySummary> => {
      const { id, deliveryId } = parseInput(deliveryParams, request.params);
      const delivery = await manage(request, async (s) => {
        const [endpoint] = await loadEndpoints(s.tx, s.organisationId, id);
        if (!endpoint) throw notFound('Webhook endpoint not found.');
        if (endpoint.status !== 'active') throw endpointOff();
        // A copy with the same event id, so receivers can still drop repeats.
        const [row] = (
          await s.tx.execute<DeliveryRow>(sql`
            insert into webhook_deliveries
              (organisation_id, endpoint_id, event_id, event_type, payload, contact_id)
            -- The contact goes with the copy, so deleting it erases the copy too (AUD-234).
            select organisation_id, endpoint_id, event_id, event_type, payload, contact_id
            from webhook_deliveries
            where organisation_id = ${s.organisationId} and endpoint_id = ${id}
              and id = ${deliveryId} and status <> 'pending'
            returning *`)
        ).rows;
        if (!row) throw notFound('Delivery not found, or still being sent.');
        return toDelivery(row);
      });
      reply.code(202);
      return delivery;
    },
  );
}
