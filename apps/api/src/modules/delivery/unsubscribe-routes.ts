/**
 * Public unsubscribe endpoints (ADR-0010). No session: the signed token in
 * the link is the authority, and it can only unsubscribe the one contact it
 * names, from the campaign's audience.
 *
 * - GET  /api/unsubscribe/:token  what the confirmation page shows.
 * - POST /api/unsubscribe/:token  unsubscribe. Used by the page's button and
 *   by mail clients for RFC 8058 one-click (`List-Unsubscribe-Post`), which
 *   POST a form body without cookies or an Origin we know. Repeating it is
 *   harmless.
 *
 * A GET never unsubscribes: link scanners open links in emails.
 */
import { quietRoute } from '../analytics/tracking-routes.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { and, eq, inArray, isNull, ne } from 'drizzle-orm';
import { z } from 'zod';
import type { UnsubscribeInfo } from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import {
  audienceMemberships,
  audiences,
  campaignRecipients,
  campaigns,
  contacts,
  organisations,
} from '../../db/schema/index.js';
import { withTenant } from '../../db/tenant.js';
import {
  verifyUnsubscribeToken,
  type UnsubscribeTarget,
} from '../../delivery/unsubscribe-token.js';
import { AppError, parseInput } from '../../lib/errors.js';
import { clientMeta } from '../../lib/http.js';
import { markCampaignChanged } from '../analytics/dirty.js';
import { recordContactEvents } from '../contacts/service.js';

const tokenParams = z.object({ token: z.string().min(1).max(200) });

const invalidLink = () =>
  new AppError(
    400,
    'INVALID_LINK',
    'This unsubscribe link is not valid. Use the link from the most recent email you received.',
  );

/**
 * The audiences the link unsubscribes from: the campaign's audience, or if
 * that no longer exists, every audience the contact is still in (never fewer
 * than the person asked for).
 */
async function targetAudiences(tx: Transaction, target: UnsubscribeTarget) {
  const [campaign] = await tx
    .select({ audienceId: campaigns.audienceId, audienceName: audiences.name })
    .from(campaigns)
    .leftJoin(
      audiences,
      and(
        eq(audiences.organisationId, target.organisationId),
        eq(audiences.id, campaigns.audienceId),
      ),
    )
    .where(
      and(eq(campaigns.organisationId, target.organisationId), eq(campaigns.id, target.campaignId)),
    );
  if (campaign?.audienceId && campaign.audienceName !== null) {
    return { audienceIds: [campaign.audienceId], audienceName: campaign.audienceName };
  }
  const all = await tx
    .select({ audienceId: audienceMemberships.audienceId })
    .from(audienceMemberships)
    .where(
      and(
        eq(audienceMemberships.organisationId, target.organisationId),
        eq(audienceMemberships.contactId, target.contactId),
      ),
    );
  return { audienceIds: all.map((m) => m.audienceId), audienceName: null };
}

export async function unsubscribeRoutes(app: FastifyInstance): Promise<void> {
  // RFC 8058 clients send `List-Unsubscribe=One-Click` as a form (either
  // encoding). The body carries nothing we need, so it is read and ignored.
  app.addContentTypeParser(
    ['application/x-www-form-urlencoded', 'multipart/form-data', 'text/plain'],
    { parseAs: 'string', bodyLimit: 4 * 1024 },
    (_request, _body, done) => done(null, {}),
  );

  // Limited per link, not per address: mailbox providers send RFC 8058
  // one-click requests for all their users from a few shared servers, and a
  // per-IP limit would refuse real unsubscribes during a large campaign.
  // Forged links fail the signature check before any database work.
  const rateLimit = {
    max: 10,
    timeWindow: '1 minute',
    keyGenerator: (request: FastifyRequest) => {
      const token = (request.params as { token?: unknown }).token;
      return `unsubscribe:${typeof token === 'string' ? token.slice(0, 100) : ''}`;
    },
  };

  app.get('/api/unsubscribe/:token', { ...quietRoute, config: { rateLimit } }, async (request) => {
    const { token } = parseInput(tokenParams, request.params);
    const target = verifyUnsubscribeToken(app.config.UNSUBSCRIBE_SECRET, token);
    if (!target) throw invalidLink();
    return withTenant(
      app.db,
      { organisationId: target.organisationId, userId: null },
      async (tx): Promise<UnsubscribeInfo> => {
        const [org] = await tx
          .select({ name: organisations.name })
          .from(organisations)
          .where(eq(organisations.id, target.organisationId));
        if (!org) throw invalidLink();
        const { audienceIds, audienceName } = await targetAudiences(tx, target);
        const stillSubscribed =
          audienceIds.length > 0
            ? await tx
                .select({ audienceId: audienceMemberships.audienceId })
                .from(audienceMemberships)
                .where(
                  and(
                    eq(audienceMemberships.organisationId, target.organisationId),
                    eq(audienceMemberships.contactId, target.contactId),
                    inArray(audienceMemberships.audienceId, audienceIds),
                    ne(audienceMemberships.status, 'unsubscribed'),
                  ),
                )
                .limit(1)
            : [];
        return {
          organisationName: org.name,
          audienceName,
          unsubscribed: stillSubscribed.length === 0,
        };
      },
    );
  });

  app.post('/api/unsubscribe/:token', { ...quietRoute, config: { rateLimit } }, async (request) => {
    const { token } = parseInput(tokenParams, request.params);
    const target = verifyUnsubscribeToken(app.config.UNSUBSCRIBE_SECRET, token);
    if (!target) throw invalidLink();
    const { ipAddress } = clientMeta(request);
    await withTenant(
      app.db,
      { organisationId: target.organisationId, userId: null },
      async (tx) => {
        const [contact] = await tx
          .select({ id: contacts.id })
          .from(contacts)
          .where(
            and(
              eq(contacts.organisationId, target.organisationId),
              eq(contacts.id, target.contactId),
            ),
          )
          .for('update');
        // Deleted since: nothing will be sent to it, so there is nothing to do.
        if (!contact) return;
        const { audienceIds } = await targetAudiences(tx, target);
        if (audienceIds.length > 0) {
          const now = new Date();
          const changed = await tx
            .update(audienceMemberships)
            .set({
              status: 'unsubscribed',
              source: 'unsubscribe_link',
              statusChangedAt: now,
              unsubscribedAt: now,
            })
            .where(
              and(
                eq(audienceMemberships.organisationId, target.organisationId),
                eq(audienceMemberships.contactId, target.contactId),
                inArray(audienceMemberships.audienceId, audienceIds),
                ne(audienceMemberships.status, 'unsubscribed'),
              ),
            )
            .returning({ audienceId: audienceMemberships.audienceId });
          await recordContactEvents(
            tx,
            { organisationId: target.organisationId, actorUserId: null, ipAddress },
            changed.map((m) => ({
              contactId: target.contactId,
              kind: 'unsubscribed' as const,
              audienceId: m.audienceId,
              source: 'unsubscribe_link' as const,
              metadata: { campaignId: target.campaignId },
            })),
          );
        }
        // Counted against the campaign that carried the link.
        await tx
          .update(campaignRecipients)
          .set({ unsubscribedAt: new Date() })
          .where(
            and(
              eq(campaignRecipients.organisationId, target.organisationId),
              eq(campaignRecipients.campaignId, target.campaignId),
              eq(campaignRecipients.contactId, target.contactId),
              // Only the first unsubscribe counts.
              isNull(campaignRecipients.unsubscribedAt),
            ),
          );
        await markCampaignChanged(tx, target.organisationId, target.campaignId);
      },
    );
    return { unsubscribed: true };
  });
}
