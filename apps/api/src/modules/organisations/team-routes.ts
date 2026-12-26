import type { FastifyInstance } from 'fastify';
import { assertRoomFor } from '../billing/entitlements.js';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  canAssignRole,
  createInvitationSchema,
  hasPermission,
  updateMemberRoleSchema,
  type InvitationSummary,
  type OrganisationRole,
} from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import { invitations, memberships, users } from '../../db/schema/index.js';
import { enqueuePlatformEmailAfterCommit } from '../../jobs/queue.js';
import { recordAudit } from '../../lib/audit.js';
import { AppError, forbidden, isUniqueViolation, notFound, parseInput } from '../../lib/errors.js';
import { clientMeta, requireAuth, userRateLimitKey } from '../../lib/http.js';
import { inActiveOrganisation } from '../../lib/organisation-scope.js';
import { INVITATION_TTL_MS } from '../auth/tokens.js';

const idParams = z.object({ id: z.uuid() });
const userParams = z.object({ userId: z.uuid() });
const notFoundInvitation = () => notFound('Invitation not found.');
const RESEND_COOLDOWN_MS = 2 * 60 * 1000;

/**
 * Invitations make Mailora email arbitrary addresses, so only accounts that
 * have proven control of their own address may send them (anti-abuse).
 */
function requireVerifiedEmail(auth: { user: { emailVerified: boolean } }): void {
  if (!auth.user.emailVerified) {
    throw new AppError(
      403,
      'EMAIL_NOT_VERIFIED',
      'Verify your email address before inviting teammates.',
    );
  }
}

/**
 * Lock the organisation's owner memberships and count them. Taking the row
 * locks serialises concurrent demotions/removals so two owners cannot remove
 * each other and leave the organisation ownerless.
 */
async function lockedOwnerCount(tx: Transaction, organisationId: string): Promise<number> {
  const result = await tx.execute<{ id: string }>(
    sql`select id from memberships where organisation_id = ${organisationId} and role = 'owner' order by id for update`,
  );
  return result.rows.length;
}

/**
 * The caller's role, re-read under a row lock after the owner lock is held.
 * The role checked on entry can be stale if a concurrent request changed it
 * while this one waited for the lock.
 */
async function lockedActorRole(
  tx: Transaction,
  organisationId: string,
  userId: string,
): Promise<OrganisationRole> {
  const [row] = await tx
    .select({ role: memberships.role })
    .from(memberships)
    .where(and(eq(memberships.organisationId, organisationId), eq(memberships.userId, userId)))
    .limit(1)
    .for('update');
  if (!row) throw forbidden();
  return row.role;
}

export async function teamRoutes(app: FastifyInstance): Promise<void> {
  // ---- Invitations ---------------------------------------------------------

  app.get('/api/organisation/invitations', async (request) => {
    const auth = await requireAuth(request);
    const rows = await inActiveOrganisation(
      app.db,
      auth,
      'members:read',
      ({ tx, organisationId }) =>
        tx
          .select({
            id: invitations.id,
            email: invitations.email,
            role: invitations.role,
            invitedByName: users.name,
            createdAt: invitations.createdAt,
            expiresAt: invitations.expiresAt,
            lastSentAt: invitations.lastSentAt,
          })
          .from(invitations)
          .leftJoin(users, eq(users.id, invitations.invitedByUserId))
          .where(
            and(
              eq(invitations.organisationId, organisationId),
              isNull(invitations.acceptedAt),
              isNull(invitations.revokedAt),
            ),
          )
          .orderBy(desc(invitations.createdAt))
          .limit(200),
    );
    const now = Date.now();
    const result: InvitationSummary[] = rows.map((r) => ({
      ...r,
      createdAt: r.createdAt.toISOString(),
      expiresAt: r.expiresAt.toISOString(),
      lastSentAt: r.lastSentAt?.toISOString() ?? null,
      expired: r.expiresAt.getTime() <= now,
    }));
    return { invitations: result };
  });

  app.post(
    '/api/organisation/invitations',
    { config: { rateLimit: { max: 50, timeWindow: '1 hour', keyGenerator: userRateLimitKey } } },
    async (request, reply) => {
      const auth = await requireAuth(request);
      requireVerifiedEmail(auth);
      const input = parseInput(createInvitationSchema, request.body);
      const meta = clientMeta(request);

      const created = await inActiveOrganisation(
        app.db,
        auth,
        'members:manage',
        async ({ tx, organisationId, role }) => {
          if (!canAssignRole(role, input.role)) {
            throw forbidden('You cannot invite someone with that role.');
          }
          const [existingMember] = await tx
            .select({ id: memberships.id })
            .from(memberships)
            .innerJoin(users, eq(users.id, memberships.userId))
            .where(
              and(eq(memberships.organisationId, organisationId), eq(users.email, input.email)),
            )
            .limit(1);
          if (existingMember) {
            throw new AppError(409, 'ALREADY_MEMBER', 'This person is already a member.', {
              email: ['This person is already a member.'],
            });
          }
          // Members and pending invitations count towards the plan (ADR-0016).
          await assertRoomFor(tx, organisationId, 'users');
          try {
            // Savepoint so a duplicate does not abort the surrounding transaction.
            const [invitation] = await tx.transaction((sp) =>
              sp
                .insert(invitations)
                .values({
                  organisationId,
                  email: input.email,
                  role: input.role,
                  invitedByUserId: auth.user.id,
                  expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
                })
                .returning({ id: invitations.id }),
            );
            if (!invitation) throw new Error('Invitation insert returned no row');
            await recordAudit(tx, {
              organisationId,
              actorUserId: auth.user.id,
              action: 'invitation.created',
              targetType: 'invitation',
              targetId: invitation.id,
              metadata: { role: input.role },
              ipAddress: meta.ipAddress,
            });
            return { id: invitation.id, organisationId };
          } catch (err) {
            if (isUniqueViolation(err, 'invitations_pending_email_key')) {
              throw new AppError(
                409,
                'ALREADY_INVITED',
                'This person already has a pending invitation. Resend it instead.',
                { email: ['This person already has a pending invitation.'] },
              );
            }
            throw err;
          }
        },
      );

      await enqueuePlatformEmailAfterCommit(
        app.jobs,
        { kind: 'invitation', organisationId: created.organisationId, invitationId: created.id },
        request.log,
      );
      reply.code(201);
      return { id: created.id };
    },
  );

  app.post(
    '/api/organisation/invitations/:id/resend',
    { config: { rateLimit: { max: 30, timeWindow: '1 hour', keyGenerator: userRateLimitKey } } },
    async (request, reply) => {
      const auth = await requireAuth(request);
      requireVerifiedEmail(auth);
      const { id } = parseInput(idParams, request.params);
      const organisationId = await inActiveOrganisation(
        app.db,
        auth,
        'members:manage',
        async ({ tx, organisationId }) => {
          // Cooldown per invitation, so resend cannot be used to spam one inbox.
          const [current] = await tx
            .select({
              updatedAt: invitations.updatedAt,
              lastSentAt: invitations.lastSentAt,
              expiresAt: invitations.expiresAt,
            })
            .from(invitations)
            .where(and(eq(invitations.id, id), eq(invitations.organisationId, organisationId)))
            .limit(1)
            .for('update');
          if (!current) throw notFoundInvitation();
          const lastActivity = Math.max(
            current.updatedAt.getTime(),
            current.lastSentAt?.getTime() ?? 0,
          );
          if (Date.now() - lastActivity < RESEND_COOLDOWN_MS) {
            throw new AppError(
              429,
              'RESEND_TOO_SOON',
              'This invitation was sent moments ago. Wait a couple of minutes before resending.',
            );
          }
          // An expired invitation no longer counts towards the plan's users:
          // renewing it needs room again (ADR-0016).
          if (current.expiresAt.getTime() <= Date.now()) {
            await assertRoomFor(tx, organisationId, 'users');
          }
          const [updated] = await tx
            .update(invitations)
            // A resend also renews the expiry.
            .set({ expiresAt: new Date(Date.now() + INVITATION_TTL_MS), updatedAt: new Date() })
            .where(
              and(
                eq(invitations.id, id),
                eq(invitations.organisationId, organisationId),
                isNull(invitations.acceptedAt),
                isNull(invitations.revokedAt),
              ),
            )
            .returning({ id: invitations.id });
          if (!updated) throw notFoundInvitation();
          await recordAudit(tx, {
            organisationId,
            actorUserId: auth.user.id,
            action: 'invitation.resent',
            targetType: 'invitation',
            targetId: id,
            ipAddress: clientMeta(request).ipAddress,
          });
          return organisationId;
        },
      );
      await enqueuePlatformEmailAfterCommit(
        app.jobs,
        { kind: 'invitation', organisationId, invitationId: id },
        request.log,
      );
      reply.code(202);
      return { status: 'sent' };
    },
  );

  app.delete('/api/organisation/invitations/:id', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    await inActiveOrganisation(app.db, auth, 'members:manage', async ({ tx, organisationId }) => {
      const [revoked] = await tx
        .update(invitations)
        .set({ revokedAt: new Date(), tokenHash: null, updatedAt: new Date() })
        .where(
          and(
            eq(invitations.id, id),
            eq(invitations.organisationId, organisationId),
            isNull(invitations.acceptedAt),
            isNull(invitations.revokedAt),
          ),
        )
        .returning({ id: invitations.id });
      if (!revoked) throw notFoundInvitation();
      await recordAudit(tx, {
        organisationId,
        actorUserId: auth.user.id,
        action: 'invitation.revoked',
        targetType: 'invitation',
        targetId: id,
        ipAddress: clientMeta(request).ipAddress,
      });
    });
    reply.code(204);
    return reply.send();
  });

  // ---- Members -------------------------------------------------------------

  app.patch('/api/organisation/members/:userId', async (request) => {
    const auth = await requireAuth(request);
    const { userId } = parseInput(userParams, request.params);
    const { role: newRole } = parseInput(updateMemberRoleSchema, request.body);
    if (userId === auth.user.id) {
      throw new AppError(403, 'CANNOT_CHANGE_OWN_ROLE', 'You cannot change your own role.');
    }
    await inActiveOrganisation(app.db, auth, 'members:manage', async ({ tx, organisationId }) => {
      const owners = await lockedOwnerCount(tx, organisationId);
      const role = await lockedActorRole(tx, organisationId, auth.user.id);
      if (!hasPermission(role, 'members:manage')) throw forbidden();
      const [target] = await tx
        .select({ role: memberships.role })
        .from(memberships)
        .where(and(eq(memberships.organisationId, organisationId), eq(memberships.userId, userId)))
        .limit(1)
        .for('update');
      if (!target) throw notFound('Member not found.');
      if (target.role === 'owner' && role !== 'owner') {
        throw forbidden('Only an owner can change another owner’s role.');
      }
      if (!canAssignRole(role, newRole)) throw forbidden('You cannot assign that role.');
      if (target.role === 'owner' && newRole !== 'owner' && owners <= 1) {
        throw new AppError(409, 'LAST_OWNER', 'An organisation needs at least one owner.');
      }
      if (target.role === newRole) return;
      await tx
        .update(memberships)
        .set({ role: newRole, updatedAt: new Date() })
        .where(and(eq(memberships.organisationId, organisationId), eq(memberships.userId, userId)));
      await recordAudit(tx, {
        organisationId,
        actorUserId: auth.user.id,
        action: 'member.role_changed',
        targetType: 'user',
        targetId: userId,
        metadata: { from: target.role, to: newRole },
        ipAddress: clientMeta(request).ipAddress,
      });
    });
    return { status: 'updated' };
  });

  app.delete('/api/organisation/members/:userId', async (request, reply) => {
    const auth = await requireAuth(request);
    const { userId } = parseInput(userParams, request.params);
    const leaving = userId === auth.user.id;
    // Anyone may leave; removing someone else needs members:manage.
    await inActiveOrganisation(
      app.db,
      auth,
      leaving ? 'organisation:read' : 'members:manage',
      async ({ tx, organisationId }) => {
        const owners = await lockedOwnerCount(tx, organisationId);
        const role = await lockedActorRole(tx, organisationId, auth.user.id);
        const [target] = await tx
          .select({ role: memberships.role })
          .from(memberships)
          .where(
            and(eq(memberships.organisationId, organisationId), eq(memberships.userId, userId)),
          )
          .limit(1)
          .for('update');
        if (!target) throw notFound('Member not found.');
        if (!leaving && target.role === 'owner' && role !== 'owner') {
          throw forbidden('Only an owner can remove another owner.');
        }
        if (!leaving && !hasPermission(role, 'members:manage')) throw forbidden();
        if (target.role === 'owner' && owners <= 1) {
          throw new AppError(
            409,
            'LAST_OWNER',
            leaving
              ? 'Make someone else an owner before you leave.'
              : 'An organisation needs at least one owner.',
          );
        }
        await tx
          .delete(memberships)
          .where(
            and(eq(memberships.organisationId, organisationId), eq(memberships.userId, userId)),
          );
        await recordAudit(tx, {
          organisationId,
          actorUserId: auth.user.id,
          action: leaving ? 'member.left' : 'member.removed',
          targetType: 'user',
          targetId: userId,
          metadata: { role: target.role },
          ipAddress: clientMeta(request).ipAddress,
        });
      },
    );
    reply.code(204);
    return reply.send();
  });
}
