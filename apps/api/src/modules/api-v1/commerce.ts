/**
 * E-commerce events and read-only campaigns for API v1 (ADR-0015).
 *
 * Orders and abandoned carts are kept only for known contacts; repeats of an
 * `externalId` count once. An order is attributed to the campaign whose email
 * the contact most recently clicked (a person, not a scanner) within
 * `attributionDays` before it.
 */
import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  INTEGRATION_LIMITS,
  apiListQuerySchema,
  commerceEventSchema,
  type CommerceEventResult,
} from '@mailora/shared';
import { notFound, parseInput } from '../../lib/errors.js';
import { invalidCursor } from '../../lib/pagination.js';
import { enrolFromEvents } from '../automations/enrol.js';
import { emitWebhookEvents } from '../webhooks/emit.js';
import { inApiScope } from './plugin.js';

const idParams = z.object({ id: z.uuid() });

type CampaignRow = {
  id: string;
  name: string;
  status: string;
  subject: string;
  scheduled_at: Date | null;
  started_at: Date | null;
  completed_at: Date | null;
  created_at: Date;
  sent: number | null;
  delivered: number | null;
  opens: number | null;
  clicks: number | null;
  bounces: number | null;
  complaints: number | null;
  unsubscribes: number | null;
  orders: number;
  revenue: Record<string, number> | null;
};

const iso = (v: Date | null) => (v ? new Date(v).toISOString() : null);

const toApiCampaign = (r: CampaignRow) => ({
  id: r.id,
  name: r.name,
  status: r.status,
  subject: r.subject,
  scheduledAt: iso(r.scheduled_at),
  startedAt: iso(r.started_at),
  completedAt: iso(r.completed_at),
  createdAt: iso(r.created_at)!,
  totals: {
    sent: r.sent ?? 0,
    delivered: r.delivered ?? 0,
    uniqueOpens: r.opens ?? 0,
    uniqueClicks: r.clicks ?? 0,
    bounces: r.bounces ?? 0,
    complaints: r.complaints ?? 0,
    unsubscribes: r.unsubscribes ?? 0,
    orders: r.orders,
    revenue: r.revenue ?? {},
  },
});

const campaignSelect = (organisationId: string) => sql`
  select c.id, c.name, c.status, c.subject, c.scheduled_at, c.started_at, c.completed_at,
         c.created_at, s.sent, s.delivered, s.opens_human_unique as opens,
         s.clicks_human_unique as clicks, s.hard_bounces + s.soft_bounces as bounces,
         s.complaints, s.unsubscribes,
         coalesce(o.orders, 0) as orders, o.revenue
  from campaigns c
  left join campaign_stats s on s.organisation_id = c.organisation_id and s.campaign_id = c.id
  left join lateral (
    select count(*)::int as orders,
           (select jsonb_object_agg(currency, total) from (
              select currency, sum(total_minor)::bigint as total from commerce_events
              where organisation_id = c.organisation_id and attributed_campaign_id = c.id
                and type = 'order_placed'
              group by currency) t) as revenue
    from commerce_events e
    where e.organisation_id = c.organisation_id and e.attributed_campaign_id = c.id
      and e.type = 'order_placed'
  ) o on true
  where c.organisation_id = ${organisationId} and c.kind = 'regular'`;

export async function apiV1CommerceRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/campaigns', async (request) => {
    const q = parseInput(apiListQuerySchema, request.query);
    return inApiScope(app, request, 'campaigns:read', async ({ tx, organisationId }) => {
      let after: { at: string; id: string } | null = null;
      if (q.cursor) {
        try {
          const [at, id] = JSON.parse(Buffer.from(q.cursor, 'base64url').toString()) as [
            string,
            string,
          ];
          if (!/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(at) || !/^[0-9a-f-]{36}$/.test(id)) {
            throw new Error('bad cursor');
          }
          after = { at, id };
        } catch {
          throw invalidCursor();
        }
      }
      const rows = (
        await tx.execute<CampaignRow & { k: string }>(sql`
          select *, to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as k
          from (${campaignSelect(organisationId)}) x
          ${after ? sql`where (created_at, id) < (${after.at}::timestamptz, ${after.id}::uuid)` : sql``}
          order by created_at desc, id desc
          limit ${q.limit + 1}`)
      ).rows;
      const page = rows.slice(0, q.limit);
      const last = page.at(-1);
      return {
        items: page.map(toApiCampaign),
        nextCursor:
          rows.length > q.limit && last
            ? Buffer.from(JSON.stringify([last.k, last.id])).toString('base64url')
            : null,
      };
    });
  });

  app.get('/api/v1/campaigns/:id', async (request) => {
    const { id } = parseInput(idParams, request.params);
    return inApiScope(app, request, 'campaigns:read', async ({ tx, organisationId }) => {
      const [row] = (
        await tx.execute<CampaignRow>(sql`${campaignSelect(organisationId)} and c.id = ${id}`)
      ).rows;
      if (!row) throw notFound('Campaign not found.');
      return toApiCampaign(row);
    });
  });

  app.post('/api/v1/events', async (request, reply): Promise<CommerceEventResult> => {
    const input = parseInput(commerceEventSchema, request.body);
    const canReadContacts = request.apiKey?.scopes.includes('contacts:read') ?? false;
    const result = await inApiScope(
      app,
      request,
      'events:write',
      async ({ tx, organisationId }): Promise<CommerceEventResult & { created?: boolean }> => {
        const [contact] = (
          await tx.execute<{ id: string; email: string }>(sql`
            select id, email from contacts
            where organisation_id = ${organisationId} and email = ${input.email}`)
        ).rows;
        // Shoppers who never signed up stay out of the marketing database.
        if (!contact) return { matched: false };

        const occurredAt = input.occurredAt ?? new Date().toISOString();
        const [attributed] =
          input.type === 'order_placed'
            ? (
                await tx.execute<{ campaign_id: string }>(sql`
                  select r.campaign_id from campaign_recipients r
                  where r.organisation_id = ${organisationId} and r.contact_id = ${contact.id}
                    and r.human_clicked_at is not null
                    and r.human_clicked_at <= ${occurredAt}::timestamptz
                    and r.human_clicked_at > ${occurredAt}::timestamptz
                        - make_interval(days => ${INTEGRATION_LIMITS.attributionDays})
                  order by r.human_clicked_at desc
                  limit 1`)
              ).rows
            : [];
        const [inserted] = (
          await tx.execute<{ id: string; attributed_campaign_id: string | null }>(sql`
            insert into commerce_events
              (organisation_id, contact_id, type, external_id, currency, total_minor, items, url,
               occurred_at, attributed_campaign_id)
            values (${organisationId}, ${contact.id}, ${input.type}, ${input.externalId},
                    ${input.currency}, ${input.total}, ${JSON.stringify(input.items)}::jsonb,
                    ${input.url}, ${occurredAt}::timestamptz, ${attributed?.campaign_id ?? null})
            on conflict (organisation_id, type, external_id) do nothing
            returning id, attributed_campaign_id`)
        ).rows;
        if (!inserted) {
          // A retry from the shop: answer with the first result.
          const [first] = (
            await tx.execute<{ id: string; attributed_campaign_id: string | null }>(sql`
              select id, attributed_campaign_id from commerce_events
              where organisation_id = ${organisationId} and type = ${input.type}
                and external_id = ${input.externalId}`)
          ).rows;
          return {
            matched: true,
            id: first!.id,
            duplicate: true,
            ...(canReadContacts ? { attributedCampaignId: first!.attributed_campaign_id } : {}),
          };
        }
        // Backfilled history counts for revenue but emails nobody (AUD-242).
        const startsAutomations =
          Date.parse(occurredAt) >=
          Date.now() - INTEGRATION_LIMITS.commerceTriggerHours * 3_600_000;
        if (startsAutomations) {
          await enrolFromEvents(tx, organisationId, [
            {
              contactId: contact.id,
              kind: 'commerce',
              source: 'api',
              trigger: { commerce: input.type },
            },
          ]);
        }
        await emitWebhookEvents(tx, organisationId, [
          {
            type: input.type === 'order_placed' ? 'order.placed' : 'cart.abandoned',
            data: {
              id: inserted.id,
              externalId: input.externalId,
              contact: { id: contact.id, email: contact.email },
              currency: input.currency,
              total: input.total,
              items: input.items,
              url: input.url,
              occurredAt,
              attributedCampaignId: inserted.attributed_campaign_id,
            },
          },
        ]);
        return {
          matched: true,
          id: inserted.id,
          duplicate: false,
          ...(canReadContacts ? { attributedCampaignId: inserted.attributed_campaign_id } : {}),
          startsAutomations,
          created: true,
        };
      },
    );
    const { created, ...body } = result;
    reply.code(created ? 201 : 200);
    return body;
  });
}
