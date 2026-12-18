import type { FastifyInstance } from 'fastify';
import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  createOrganisationSchema,
  switchOrganisationSchema,
  type MemberSummary,
} from '@mailora/shared';
import { memberships, users } from '../../db/schema/index.js';
import { setTenantContext, withTenant } from '../../db/tenant.js';
import { recordAudit } from '../../lib/audit.js';
import { parseInput } from '../../lib/errors.js';
import { decodeCursor, encodeCursor } from '../../lib/pagination.js';
import { clientMeta, requireAuth } from '../../lib/http.js';
import { inActiveOrganisation, requireMembership } from '../../lib/organisation-scope.js';
import { buildMeResponse } from '../auth/routes.js';
import { setActiveOrganisation, type AuthContext } from '../auth/sessions.js';
import { createOrganisationWithOwner, listOrganisationsForUser } from './service.js';

const membersQuery = z.object({
  cursor: z.string().max(400).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(100),
});

export async function organisationRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/organisations', async (request) => {
    const auth = await requireAuth(request);
    const organisations = await withTenant(
      app.db,
      { organisationId: null, userId: auth.user.id },
      (tx) => listOrganisationsForUser(tx, auth.user.id),
    );
    return { organisations };
  });

  app.post(
    '/api/organisations',
    { config: { rateLimit: { max: 10, timeWindow: '1 hour' } } },
    async (request, reply) => {
      const auth = await requireAuth(request);
      const input = parseInput(createOrganisationSchema, request.body);
      const organisation = await app.db.transaction(async (tx) => {
        const created = await createOrganisationWithOwner(tx, {
          name: input.name,
          userId: auth.user.id,
          ipAddress: clientMeta(request).ipAddress,
        });
        await setActiveOrganisation(tx, auth.sessionId, created.id);
        return created;
      });
      reply.code(201);
      const switched: AuthContext = { ...auth, activeOrganisationId: organisation.id };
      return buildMeResponse(app, switched);
    },
  );

  app.post(
    '/api/organisations/switch',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (request) => {
      const auth = await requireAuth(request);
      const { organisationId } = parseInput(switchOrganisationSchema, request.body);
      await withTenant(app.db, { organisationId: null, userId: auth.user.id }, async (tx) => {
        await requireMembership(tx, organisationId, auth.user.id);
        await setTenantContext(tx, { organisationId, userId: auth.user.id });
        await setActiveOrganisation(tx, auth.sessionId, organisationId);
        await recordAudit(tx, {
          organisationId,
          actorUserId: auth.user.id,
          action: 'organisation.switched',
          ipAddress: clientMeta(request).ipAddress,
        });
      });
      return buildMeResponse(app, { ...auth, activeOrganisationId: organisationId });
    },
  );

  app.get('/api/organisation/members', async (request) => {
    const auth = await requireAuth(request);
    const { cursor, limit } = parseInput(membersQuery, request.query);
    const page = await inActiveOrganisation(
      app.db,
      auth,
      'members:read',
      async ({ tx, organisationId }) => {
        // Keyset pagination on (name, user id) (AUD-011).
        const after = cursor ? decodeCursor(cursor) : null;
        // Explicit organisation filter: the memberships RLS policy also exposes
        // the caller's own memberships in other organisations.
        const rows = await tx
          .select({
            userId: users.id,
            name: users.name,
            email: users.email,
            role: memberships.role,
            joinedAt: memberships.createdAt,
          })
          .from(memberships)
          .innerJoin(users, eq(users.id, memberships.userId))
          .where(
            and(
              eq(memberships.organisationId, organisationId),
              after
                ? sql`(${users.name}, ${users.id}) > (${after.key}, ${after.id}::uuid)`
                : undefined,
            ),
          )
          .orderBy(asc(users.name), asc(users.id))
          .limit(limit + 1);
        const items: MemberSummary[] = rows
          .slice(0, limit)
          .map((r) => ({ ...r, joinedAt: r.joinedAt.toISOString() }));
        const last = items[items.length - 1];
        return {
          members: items,
          nextCursor: rows.length > limit && last ? encodeCursor(last.name, last.userId) : null,
        };
      },
    );
    return page;
  });
}
