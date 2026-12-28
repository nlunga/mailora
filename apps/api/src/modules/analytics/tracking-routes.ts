/**
 * Public tracking endpoints (ADR-0012). No session: the signed token names
 * the organisation, campaign and recipient.
 *
 * - GET /api/t/o/:token.gif  the open image. Always answers with the image,
 *   whatever the token, so the response reveals nothing.
 * - GET /api/t/c/:token/:idx  a tracked link. Redirects only to the address
 *   stored for that campaign and number; an unknown token or number gets a
 *   plain "link not valid" page, never a redirect.
 *
 * Neither stores the IP address or user agent; the request is classified
 * (device, client, automated or not) and only that is kept, with the
 * country of a person's address when a country database is configured
 * (ADR-0033): never for privacy proxies or scanners, whose address is not
 * the reader's. The image is
 * served even when recording fails; a click needs the database to find its
 * address, so a failure there shows the "not valid" page (and is logged).
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { TRACKING_READY_BODY } from '../../delivery/tracking-host.js';
import { classifyRequest, PIXEL_GIF, verifyTrackingToken } from '../../delivery/tracking.js';
import { clientKey } from '../../lib/client-key.js';

const openParams = z.object({ file: z.string().max(120) });
const clickParams = z.object({
  token: z.string().max(120),
  idx: z.coerce.number().int().min(0).max(499),
});

/** Bad links one address may ask for in a minute (AUD-193). */
export const INVALID_LINKS_PER_MINUTE = 30;

/**
 * Real links are limited per link, not per address: image proxies (Gmail,
 * Apple) fetch for many people from shared servers. A link whose token does
 * not verify is limited per address instead, all of them together, so made-up
 * tokens neither get a fresh allowance each nor push real links out of the
 * limiter's memory (AUD-193). Checking a token is one HMAC, no database work.
 */
function trackingLimit(secret: string) {
  const tokenOf = (request: FastifyRequest): string => {
    const p = request.params as { file?: unknown; token?: unknown };
    if (typeof p.token === 'string') return p.token;
    return typeof p.file === 'string' ? p.file.replace(/\.gif$/, '') : '';
  };
  return {
    // Above the 100-click cap per recipient, so a link scanner following many
    // links in one email does not lock the reader out of their own click.
    max: (_request: FastifyRequest, key: string) =>
      key.startsWith('track-invalid:') ? INVALID_LINKS_PER_MINUTE : 120,
    timeWindow: '1 minute',
    keyGenerator: (request: FastifyRequest) => {
      const token = tokenOf(request);
      return verifyTrackingToken(secret, token)
        ? `track:${token}`
        : `track-invalid:${clientKey(request.ip)}`;
    },
  };
}

/**
 * The token names the organisation, campaign and recipient (signed, not
 * encrypted), so these requests are not logged: a request log line would
 * pair a recipient with an IP address and a time (ADR-0012). Warnings still
 * are, without the URL.
 */
export const quietRoute = { logLevel: 'warn' as const };

function noStore(reply: FastifyReply) {
  return reply
    .header('Cache-Control', 'no-store, no-cache, must-revalidate, private')
    .header('Pragma', 'no-cache')
    .header('Referrer-Policy', 'no-referrer')
    .header('X-Robots-Tag', 'noindex, nofollow');
}

export async function trackingRoutes(app: FastifyInstance): Promise<void> {
  const secret = app.config.UNSUBSCRIBE_SECRET;
  const rateLimit = trackingLimit(secret);

  // What a custom tracking domain is checked against (ADR-0037).
  app.get(
    '/api/t/ready',
    { ...quietRoute, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (_request, reply) => noStore(reply).type('text/plain').send(TRACKING_READY_BODY),
  );

  async function record(
    request: FastifyRequest,
    token: string,
    kind: 'open' | 'click',
    idx: number | null,
  ): Promise<string | null> {
    const target = verifyTrackingToken(secret, token);
    if (!target) return null;
    const { agent, client, device } = classifyRequest(
      request.headers['user-agent'],
      request.method,
    );
    const country = agent === 'person' ? (app.countryLookup?.country(request.ip) ?? null) : null;
    const result = await app.db.execute<{ url: string | null }>(
      sql`select app_record_email_event(
            ${target.organisationId}::uuid, ${target.campaignId}::uuid, ${target.recipientId}::bigint,
            ${kind}, ${idx}::smallint, ${agent}, ${client}, ${device}, ${country}) as url`,
    );
    return result.rows[0]?.url ?? null;
  }

  app.get('/api/t/o/:file', { ...quietRoute, config: { rateLimit } }, async (request, reply) => {
    const parsed = openParams.safeParse(request.params);
    const file = parsed.success ? parsed.data.file : '';
    if (file.endsWith('.gif')) {
      try {
        await record(request, file.slice(0, -4), 'open', null);
      } catch (err) {
        request.log.warn({ err }, 'open not recorded');
      }
    }
    return noStore(reply).type('image/gif').send(PIXEL_GIF);
  });

  app.get(
    '/api/t/c/:token/:idx',
    { ...quietRoute, config: { rateLimit } },
    async (request, reply) => {
      const parsed = clickParams.safeParse(request.params);
      let url: string | null = null;
      if (parsed.success) {
        try {
          url = await record(request, parsed.data.token, 'click', parsed.data.idx);
        } catch (err) {
          request.log.warn({ err }, 'click not recorded');
        }
      }
      // Only an address Mailora stored for this campaign, and only http(s).
      const target = url && /^https?:\/\//i.test(url) ? safeLocation(url) : null;
      if (!target) {
        return noStore(reply)
          .code(404)
          .type('text/html; charset=utf-8')
          .send(
            '<!doctype html><meta charset="utf-8"><title>Link not valid</title>' +
              '<p style="font-family:sans-serif">This link is not valid. Use the link from the email you received.</p>',
          );
      }
      return noStore(reply).redirect(target, 302);
    },
  );
}

/** A Location header value Node accepts (stored links are normalised; this guards older rows). */
function safeLocation(url: string): string | null {
  try {
    const href = new URL(url).href;
    return /^[\x21-\x7e]+$/.test(href) ? href : null;
  } catch {
    return null;
  }
}
