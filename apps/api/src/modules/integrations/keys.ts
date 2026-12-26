/**
 * API keys and the request log (ADR-0015): the team's routes. Keys are shown
 * once; only the SHA-256 hash of the full key is stored.
 */
import { createHash, randomInt } from 'node:crypto';
import { assertRoomFor } from '../billing/entitlements.js';
import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  INTEGRATION_LIMITS,
  apiKeyCreateSchema,
  type ApiKeyCreated,
  type ApiKeyScope,
  type ApiKeySummary,
  type ApiRequestLogEntry,
  type Page,
} from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import { recordAudit } from '../../lib/audit.js';
import { AppError, notFound, parseInput } from '../../lib/errors.js';
import { clientMeta, requireAuth, userRateLimitKey } from '../../lib/http.js';
import { inActiveOrganisation } from '../../lib/organisation-scope.js';
import { invalidCursor } from '../../lib/pagination.js';
import { lockForLimit } from '../contacts/service.js';

const BASE62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

function base62(length: number): string {
  let out = '';
  for (let i = 0; i < length; i += 1) out += BASE62[randomInt(BASE62.length)];
  return out;
}

/** A new key: `mlr_` + 8-character prefix + `_` + 32 characters (about 190 bits). */
export function newApiKey(): { key: string; prefix: string } {
  const prefix = base62(8);
  return { key: `mlr_${prefix}_${base62(32)}`, prefix };
}

export function hashApiKey(key: string): string {
  return createHash('sha256').update(key, 'utf8').digest('hex');
}

const iso = (v: Date | string | null) => (v ? new Date(v).toISOString() : null);

type KeyRow = {
  id: string;
  name: string;
  prefix: string;
  scopes: ApiKeyScope[];
  created_by_name: string | null;
  created_at: Date;
  last_used_at: Date | null;
  expires_at: Date | null;
  revoked_at: Date | null;
};

const toSummary = (r: KeyRow): ApiKeySummary => ({
  id: r.id,
  name: r.name,
  prefix: r.prefix,
  scopes: r.scopes,
  createdByName: r.created_by_name,
  createdAt: iso(r.created_at)!,
  lastUsedAt: iso(r.last_used_at),
  expiresAt: iso(r.expires_at),
  revokedAt: iso(r.revoked_at),
});

async function loadKeys(tx: Transaction, organisationId: string, id?: string) {
  return (
    await tx.execute<KeyRow>(sql`
      select k.id, k.name, k.prefix, k.scopes, u.name as created_by_name, k.created_at,
             k.last_used_at, k.expires_at, k.revoked_at
      from api_keys k left join users u on u.id = k.created_by_user_id
      where k.organisation_id = ${organisationId} ${id ? sql`and k.id = ${id}` : sql``}
      order by k.revoked_at is not null, k.created_at desc`)
  ).rows;
}

const idParams = z.object({ id: z.uuid() });

/** Log and delivery pages go by their bigint id, newest first. */
export const encodeIdCursor = (id: number) => Buffer.from(String(id), 'utf8').toString('base64url');
export function decodeIdCursor(cursor: string): number {
  const text = Buffer.from(cursor, 'base64url').toString('utf8');
  if (!/^[1-9]\d{0,15}$/.test(text)) throw invalidCursor();
  return Number(text);
}
const logQuery = z.object({
  cursor: z.string().max(300).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  keyId: z.uuid().optional(),
  errorsOnly: z.enum(['1', 'true']).optional(),
});

export async function apiKeyRoutes(app: FastifyInstance): Promise<void> {
  const writeLimit = { max: 20, timeWindow: '1 minute', keyGenerator: userRateLimitKey };

  app.get('/api/integrations/api-keys', async (request): Promise<ApiKeySummary[]> => {
    const auth = await requireAuth(request);
    return inActiveOrganisation(app.db, auth, 'integrations:read', async ({ tx, organisationId }) =>
      (await loadKeys(tx, organisationId)).map(toSummary),
    );
  });

  app.post(
    '/api/integrations/api-keys',
    { config: { rateLimit: writeLimit } },
    async (request, reply): Promise<ApiKeyCreated> => {
      const auth = await requireAuth(request);
      const input = parseInput(apiKeyCreateSchema, request.body);
      const created = await inActiveOrganisation(
        app.db,
        auth,
        'integrations:manage',
        async ({ tx, organisationId }) => {
          await lockForLimit(tx, organisationId, 'api_keys');
          const [{ n } = { n: 0 }] = (
            await tx.execute<{ n: number }>(sql`
              select count(*)::int as n from api_keys
              where organisation_id = ${organisationId} and revoked_at is null
                and (expires_at is null or expires_at > now())`)
          ).rows;
          if (n >= INTEGRATION_LIMITS.apiKeys) {
            throw new AppError(
              409,
              'LIMIT_REACHED',
              `An organisation can have at most ${INTEGRATION_LIMITS.apiKeys} active API keys. Revoke one first.`,
            );
          }
          await assertRoomFor(tx, organisationId, 'integrations');
          const { key, prefix } = newApiKey();
          const [row] = (
            await tx.execute<{ id: string }>(sql`
              insert into api_keys
                (organisation_id, name, prefix, key_hash, scopes, created_by_user_id, expires_at)
              values (${organisationId}, ${input.name}, ${prefix}, ${hashApiKey(key)},
                      ${`{${input.scopes.join(',')}}`}::text[], ${auth.user.id},
                      ${input.expiresInDays ? sql`now() + make_interval(days => ${input.expiresInDays})` : null})
              returning id`)
          ).rows;
          await recordAudit(tx, {
            organisationId,
            actorUserId: auth.user.id,
            action: 'api_key.created',
            targetType: 'api_key',
            targetId: row!.id,
            metadata: { name: input.name, prefix, scopes: input.scopes },
            ipAddress: clientMeta(request).ipAddress,
          });
          const [summary] = await loadKeys(tx, organisationId, row!.id);
          return { ...toSummary(summary!), key };
        },
      );
      reply.code(201);
      // The key is never shown again: keep it out of caches.
      reply.header('cache-control', 'no-store');
      return created;
    },
  );

  app.post(
    '/api/integrations/api-keys/:id/revoke',
    { config: { rateLimit: writeLimit } },
    async (request): Promise<ApiKeySummary> => {
      const auth = await requireAuth(request);
      const { id } = parseInput(idParams, request.params);
      return inActiveOrganisation(
        app.db,
        auth,
        'integrations:manage',
        async ({ tx, organisationId }) => {
          const [row] = (
            await tx.execute<{ id: string; prefix: string; changed: boolean }>(sql`
              update api_keys set revoked_at = coalesce(revoked_at, now())
              where organisation_id = ${organisationId} and id = ${id}
              returning id, prefix, (xmax <> 0) as changed`)
          ).rows;
          if (!row) throw notFound('API key not found.');
          await recordAudit(tx, {
            organisationId,
            actorUserId: auth.user.id,
            action: 'api_key.revoked',
            targetType: 'api_key',
            targetId: id,
            metadata: { prefix: row.prefix },
            ipAddress: clientMeta(request).ipAddress,
          });
          const [summary] = await loadKeys(tx, organisationId, id);
          return toSummary(summary!);
        },
      );
    },
  );

  app.get('/api/integrations/api-logs', async (request): Promise<Page<ApiRequestLogEntry>> => {
    const auth = await requireAuth(request);
    const q = parseInput(logQuery, request.query);
    return inActiveOrganisation(
      app.db,
      auth,
      'integrations:read',
      async ({ tx, organisationId }) => {
        const after = q.cursor ? decodeIdCursor(q.cursor) : null;
        const rows = (
          await tx.execute<{
            id: number;
            key_name: string | null;
            key_prefix: string | null;
            method: string;
            route: string;
            status: number;
            error_code: string | null;
            duration_ms: number;
            ip_address: string | null;
            occurred_at: Date;
          }>(sql`
          select l.id, k.name as key_name, k.prefix as key_prefix, l.method, l.route, l.status,
                 l.error_code, l.duration_ms, host(l.ip_address) as ip_address, l.occurred_at
          from api_request_logs l
          left join api_keys k on k.organisation_id = l.organisation_id and k.id = l.api_key_id
          where l.organisation_id = ${organisationId}
            ${q.keyId ? sql`and l.api_key_id = ${q.keyId}` : sql``}
            ${q.errorsOnly ? sql`and l.status >= 400` : sql``}
            ${after ? sql`and l.id < ${after}` : sql``}
          order by l.id desc
          limit ${q.limit + 1}`)
        ).rows;
        const page = rows.slice(0, q.limit);
        const last = page.at(-1);
        return {
          items: page.map((r) => ({
            id: Number(r.id),
            keyName: r.key_name,
            keyPrefix: r.key_prefix,
            method: r.method,
            route: r.route,
            status: r.status,
            errorCode: r.error_code,
            durationMs: r.duration_ms,
            ipAddress: r.ip_address,
            occurredAt: iso(r.occurred_at)!,
          })),
          nextCursor: rows.length > q.limit && last ? encodeIdCursor(Number(last.id)) : null,
        };
      },
    );
  });
}
