/**
 * API v1 (ADR-0015): authentication by API key, scopes, per-key rate limits
 * and the request log, for every route registered inside this plugin.
 *
 * - `Authorization: Bearer mlr_…` only; the session cookie is never read
 *   (`getAuth` refuses sessions on /api/v1, and the origin check exempts it).
 * - 120 requests a minute per key, with RateLimit headers; 30 a minute per IP
 *   address (IPv6 by /64) for requests with a missing or wrong key.
 * - One log row per authenticated request: route pattern, status, error code,
 *   duration and IP address. No bodies and no query values.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { planLimitError } from '../billing/entitlements.js';
import { takeApiRequest } from '../billing/usage.js';
import { sql } from 'drizzle-orm';
import {
  API_KEY_PATTERN,
  INTEGRATION_LIMITS,
  nextUsagePeriodStart,
  type ApiKeyScope,
} from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import { withTenant } from '../../db/tenant.js';
import { clientKey } from '../../lib/client-key.js';
import { AppError, forbidden } from '../../lib/errors.js';
import { clientMeta } from '../../lib/http.js';
import { databaseRateCounter, type RateCounter } from '../../lib/rate-store.js';
import type { EventContext } from '../contacts/service.js';
import { hashApiKey } from '../integrations/keys.js';

export interface ApiKeyContext {
  organisationId: string;
  keyId: string;
  scopes: ApiKeyScope[];
}

declare module 'fastify' {
  interface FastifyRequest {
    apiKey?: ApiKeyContext;
    apiStartedAt?: number;
    apiSkipLog?: boolean;
  }
}

export interface ApiScope {
  tx: Transaction;
  organisationId: string;
  keyId: string;
  /** For contact history: source `api`, no user. */
  ctx: EventContext;
}

const invalidKey = () =>
  new AppError(401, 'API_KEY_INVALID', 'The API key is missing, wrong, expired or revoked.');

/** Routes that need no key: the API description. */
const PUBLIC_ROUTES = new Set(['/api/v1/openapi.json']);

/**
 * Run `fn` in the key's organisation, after checking the key has `scope`.
 * Everything inside runs under RLS for that organisation.
 */
export function inApiScope<T>(
  app: FastifyInstance,
  request: FastifyRequest,
  scope: ApiKeyScope,
  fn: (scope: ApiScope) => Promise<T>,
): Promise<T> {
  const key = request.apiKey;
  if (!key) throw invalidKey();
  if (!key.scopes.includes(scope)) {
    throw forbidden(`This API key does not have the ${scope} permission.`);
  }
  return withTenant(app.db, { organisationId: key.organisationId, userId: null }, (tx) =>
    fn({
      tx,
      organisationId: key.organisationId,
      keyId: key.keyId,
      ctx: {
        organisationId: key.organisationId,
        actorUserId: null,
        ipAddress: clientMeta(request).ipAddress,
      },
    }),
  );
}

export interface ApiV1Options {
  perKey?: RateCounter;
  perIpBadKey?: RateCounter;
}

/** Register the v1 hooks on `app` (an encapsulated plugin holding the v1 routes). */
export function registerApiV1Hooks(app: FastifyInstance, options: ApiV1Options = {}): void {
  // Counted in the database, so the limits hold across API processes (AUD-235).
  const perKey =
    options.perKey ??
    databaseRateCounter(app.db, 'api_key', INTEGRATION_LIMITS.requestsPerMinute, 60_000);
  const perIpBadKey =
    options.perIpBadKey ??
    databaseRateCounter(
      app.db,
      'api_bad_key_ip',
      INTEGRATION_LIMITS.badKeyRequestsPerMinute,
      60_000,
    );
  // last_used_at is written at most once a minute per key.
  const touched = new Map<string, number>();
  // Until when each throttled key's refusals go unlogged.
  const throttleLogged = new Map<string, number>();
  const quotaLogged = new Map<string, number>();

  app.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
    request.apiStartedAt = performance.now();
    if (PUBLIC_ROUTES.has(request.routeOptions.url ?? '')) return;
    // Keys belong on servers: no CORS, and no caching of answers.
    reply.header('cache-control', 'no-store');

    const ipKey = clientKey(request.ip);
    const header = request.headers.authorization;
    const match = typeof header === 'string' ? /^Bearer (\S+)$/.exec(header) : null;
    const presented = match?.[1];
    let found: ApiKeyContext | null = null;
    if (presented && API_KEY_PATTERN.test(presented)) {
      const [row] = (
        await app.db.execute<{ organisation_id: string; api_key_id: string; scopes: string[] }>(
          sql`select organisation_id, api_key_id, scopes from app_api_key_by_hash(${hashApiKey(presented)})`,
        )
      ).rows;
      if (row) {
        found = {
          organisationId: row.organisation_id,
          keyId: row.api_key_id,
          scopes: row.scopes as ApiKeyScope[],
        };
      }
    }
    // The per-IP limit applies only to wrong keys: a valid key keeps working
    // from an address that others sharing it (a platform, a NAT) have
    // tripped (AUD-237). Well-formed keys are always looked up, one indexed
    // query; malformed ones are not. A wrong key is counted in the shared
    // limit (one statement); an address already over it is answered after a
    // read, without writing again.
    if (!found) {
      if ((await perIpBadKey.isOver(ipKey)) || !(await perIpBadKey.take(ipKey)).allowed) {
        throw new AppError(429, 'RATE_LIMITED', 'Too many requests with a wrong API key.');
      }
      throw invalidKey();
    }
    request.apiKey = found;

    const limit = await perKey.take(found.keyId);
    const resetSeconds = Math.ceil(limit.resetMs / 1000);
    reply.header('ratelimit-limit', INTEGRATION_LIMITS.requestsPerMinute);
    reply.header('ratelimit-remaining', limit.remaining);
    reply.header('ratelimit-reset', resetSeconds);
    if (!limit.allowed) {
      reply.header('retry-after', resetSeconds);
      // Log the first refusal in each window only, so a key in a loop cannot
      // fill the request log (AUD-247).
      const now = Date.now();
      if ((throttleLogged.get(found.keyId) ?? 0) > now) request.apiSkipLog = true;
      else {
        throttleLogged.set(found.keyId, now + limit.resetMs);
        if (throttleLogged.size > 10_000) throttleLogged.clear();
      }
      throw new AppError(
        429,
        'RATE_LIMITED',
        `This API key made too many requests. Try again in ${resetSeconds} seconds.`,
      );
    }

    // The plan's monthly API requests (ADR-0016), counted in one upsert.
    const quota = await withTenant(
      app.db,
      { organisationId: found.organisationId, userId: null },
      (tx) => takeApiRequest(tx, found.organisationId),
    );
    if (!quota.allowed) {
      const until = nextUsagePeriodStart();
      reply.header('retry-after', Math.max(1, Math.ceil((until.getTime() - Date.now()) / 1000)));
      // As for the per-minute limit: one logged refusal per key an hour.
      const at = Date.now();
      if ((quotaLogged.get(found.keyId) ?? 0) > at) request.apiSkipLog = true;
      else {
        quotaLogged.set(found.keyId, at + 3_600_000);
        if (quotaLogged.size > 10_000) quotaLogged.clear();
      }
      const error = planLimitError('monthlyApiRequests', quota.limit ?? 0, quota.plan);
      throw new AppError(429, error.code, error.message, undefined, error.details);
    }

    const now = Date.now();
    if ((touched.get(found.keyId) ?? 0) < now - 60_000) {
      touched.set(found.keyId, now);
      if (touched.size > 10_000) touched.clear();
      await withTenant(app.db, { organisationId: found.organisationId, userId: null }, (tx) =>
        tx.execute(sql`
          update api_keys set last_used_at = now()
          where organisation_id = ${found.organisationId} and id = ${found.keyId}`),
      );
    }
  });

  // The log row is written before the reply goes out, so it is never lost
  // and never races what the client does next. The error code is read from
  // the error body this API sends.
  app.addHook('onSend', async (request, reply, payload) => {
    const key = request.apiKey;
    if (!key || request.apiSkipLog) return payload;
    let errorCode: string | null = null;
    if (reply.statusCode >= 400 && typeof payload === 'string' && payload.length < 4096) {
      try {
        const code = (JSON.parse(payload) as { error?: { code?: unknown } }).error?.code;
        errorCode = typeof code === 'string' ? code.slice(0, 60) : null;
      } catch {
        errorCode = null;
      }
    }
    const durationMs = Math.round(performance.now() - (request.apiStartedAt ?? performance.now()));
    const route = (request.routeOptions.url ?? 'unknown').slice(0, 200);
    try {
      await withTenant(app.db, { organisationId: key.organisationId, userId: null }, (tx) =>
        tx.execute(sql`
          insert into api_request_logs
            (organisation_id, api_key_id, method, route, status, error_code, duration_ms, ip_address)
          values (${key.organisationId}, ${key.keyId}, ${request.method}, ${route},
                  ${reply.statusCode}, ${errorCode}, ${durationMs},
                  ${clientMeta(request).ipAddress}::inet)`),
      );
    } catch (err) {
      request.log.warn({ err }, 'api request log not written');
    }
    return payload;
  });
}
