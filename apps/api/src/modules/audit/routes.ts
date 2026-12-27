import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import {
  AUDIT_CATEGORIES,
  AUDIT_LIMITS,
  auditActionLabel,
  auditCategoryOf,
  auditQuerySchema,
  type AuditActorKind,
  type AuditEntry,
  type AuditFilters,
  type AuditPage,
} from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import { parseInput } from '../../lib/errors.js';
import { requireAuth, userRateLimitKey } from '../../lib/http.js';
import { inActiveOrganisation } from '../../lib/organisation-scope.js';
import { BIGINT_ID, TIMESTAMPTZ_TEXT, decodeCursor, encodeCursor } from '../../lib/pagination.js';

const auditLimit = {
  config: { rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: userRateLimitKey } },
};

/** Rows written by Mailora's staff: who, why and from where stay with Mailora. */
const STAFF = sql`(a.is_platform_action or a.action like 'admin.%')`;

/**
 * A page of the organisation's audit log, newest first, with each row's
 * keyset key. Used by the page and by the background export (slice B).
 */
export async function auditEntries(
  tx: Transaction,
  organisationId: string,
  q: AuditFilters,
  after: { key: string; id: string } | null,
  limit: number,
): Promise<Array<AuditEntry & { key: string }>> {
  const filters = [sql`a.organisation_id = ${organisationId}`];
  if (q.category === 'staff') {
    filters.push(STAFF);
  } else if (q.category) {
    const patterns = AUDIT_CATEGORIES[q.category].map((p) => `${p.replace(/_/g, '\\_')}%`);
    filters.push(
      sql`a.action like any (array[${sql.join(
        patterns.map((p) => sql`${p}`),
        sql`, `,
      )}]::text[])`,
      sql`not ${STAFF}`,
    );
  }
  if (q.actorUserId) filters.push(sql`a.actor_user_id = ${q.actorUserId} and not ${STAFF}`);
  // Whole UTC days, whatever the session's time zone.
  if (q.from) filters.push(sql`a.created_at >= (${q.from}::date)::timestamp at time zone 'UTC'`);
  if (q.to) {
    filters.push(sql`a.created_at < (${q.to}::date + 1)::timestamp at time zone 'UTC'`);
  }
  if (after) {
    filters.push(sql`(a.created_at, a.id) < (${after.key}::timestamptz, ${after.id}::bigint)`);
  }
  const { rows } = await tx.execute<{
    id: string;
    action: string;
    target_type: string | null;
    target_id: string | null;
    metadata: Record<string, unknown>;
    ip: string | null;
    staff: boolean;
    key: string;
    created_at: Date;
    actor_id: string | null;
    member: boolean;
    name: string | null;
    email: string | null;
    key_name: string | null;
  }>(sql`
    select a.id::text as id, a.action, a.target_type, a.target_id, a.metadata,
      host(a.ip_address) as ip, ${STAFF} as staff,
      a.created_at::text as key, a.created_at, a.actor_user_id as actor_id,
      (m.user_id is not null) as member,
      -- Details only for current members: a former member's later account changes stay theirs.
      case when m.user_id is not null then u.name end as name,
      case when m.user_id is not null then u.email end as email,
      k.name as key_name
    from audit_logs a
    left join memberships m
      on m.organisation_id = a.organisation_id and m.user_id = a.actor_user_id
    left join users u on m.user_id is not null and u.id = a.actor_user_id
    left join api_keys k
      on k.organisation_id = a.organisation_id and k.id::text = a.metadata->>'apiKeyId'
    where ${sql.join(filters, sql` and `)}
    order by a.created_at desc, a.id desc
    limit ${limit}`);
  return rows.map((r) => {
    const actorKind: AuditActorKind = r.staff
      ? 'staff'
      : r.actor_id
        ? r.member
          ? 'member'
          : 'former_member'
        : typeof r.metadata.apiKeyId === 'string'
          ? 'api_key'
          : r.ip
            ? 'outside'
            : 'system';
    return {
      id: Number(r.id),
      action: r.action,
      label: auditActionLabel(r.action),
      category: r.staff ? 'staff' : auditCategoryOf(r.action),
      actorKind,
      actor:
        actorKind === 'member' ? { userId: r.actor_id!, name: r.name!, email: r.email! } : null,
      apiKeyName: actorKind === 'api_key' ? r.key_name : null,
      byStaff: r.staff,
      targetType: r.target_type,
      targetId: r.target_id,
      metadata: r.staff ? {} : r.metadata,
      ipAddress: r.staff ? null : r.ip,
      createdAt: new Date(r.created_at).toISOString(),
      key: r.key,
    };
  });
}

/**
 * The organisation's audit log, newest first (slice A). Row-level security
 * already limits `audit_logs` to the active organisation; the explicit filter
 * keeps the index on (organisation_id, created_at) in use.
 */
export async function auditRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/organisation/audit', auditLimit, async (request): Promise<AuditPage> => {
    const auth = await requireAuth(request);
    const q = parseInput(auditQuerySchema, request.query);
    const limit = q.limit ?? AUDIT_LIMITS.pageSize;
    const after = q.cursor ? decodeCursor(q.cursor, TIMESTAMPTZ_TEXT, BIGINT_ID) : null;
    return inActiveOrganisation(app.db, auth, 'audit:read', async ({ tx, organisationId }) => {
      const rows = await auditEntries(tx, organisationId, q, after, limit + 1);
      const items: AuditEntry[] = rows.slice(0, limit).map(({ key: _key, ...entry }) => entry);
      const last = rows.length > limit ? rows[limit - 1] : undefined;
      return { items, nextCursor: last ? encodeCursor(last.key, String(last.id)) : null };
    });
  });
}
