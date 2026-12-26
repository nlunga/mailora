import type { FastifyInstance } from 'fastify';
import { assertRoomForMember } from '../billing/entitlements.js';
import { and, eq, isNull, sql } from 'drizzle-orm';
import {
  acceptInvitationNewAccountSchema,
  canAssignRole,
  invitationTokenSchema,
  type InvitationPreview,
  type OrganisationRole,
} from '@mailora/shared';
import type { Database, Transaction } from '../../db/client.js';
import { invitations, memberships, users } from '../../db/schema/index.js';
import { setTenantContext } from '../../db/tenant.js';
import { recordAudit } from '../../lib/audit.js';
import { AppError, isUniqueViolation, parseInput } from '../../lib/errors.js';
import { clientMeta, getAuth, requireAuth, setSessionCookie } from '../../lib/http.js';
import { buildMeResponse } from '../auth/routes.js';
import { hashPassword } from '../auth/password.js';
import {
  createSession,
  deleteSession,
  hashToken,
  resolveSession,
  setActiveOrganisation,
} from '../auth/sessions.js';

// A type alias (not an interface) so it satisfies db.execute's row constraint.
type InvitationRow = {
  id: string;
  organisation_id: string;
  organisation_name: string;
  organisation_status: 'active' | 'suspended';
  email: string;
  role: OrganisationRole;
  inviter_name: string | null;
  expires_at: Date;
  accepted_at: Date | null;
  revoked_at: Date | null;
};

/** One answer for every unusable token: unknown, revoked, accepted, expired or suspended. */
const invalidInvitation = () =>
  new AppError(
    404,
    'INVITATION_INVALID',
    'This invitation is no longer valid. Ask the person who invited you to send a new one.',
  );

/**
 * Resolve a still-usable invitation from its raw token via the narrow
 * SECURITY DEFINER lookup (the invitee has no organisation context yet).
 */
async function findUsableInvitation(
  db: Database | Transaction,
  token: string,
): Promise<InvitationRow> {
  const result = await db.execute<InvitationRow>(
    sql`select * from app_invitation_by_token_hash(${hashToken(token)})`,
  );
  const row = result.rows[0];
  if (
    !row ||
    row.accepted_at ||
    row.revoked_at ||
    new Date(row.expires_at).getTime() <= Date.now() ||
    row.organisation_status !== 'active'
  ) {
    throw invalidInvitation();
  }
  return row;
}

/**
 * Mark the invitation accepted and add the membership, inside `tx` and under
 * the invitation's organisation context. The conditional UPDATE makes
 * acceptance single-use even under concurrent requests.
 */
async function acceptInto(
  tx: Transaction,
  invitation: InvitationRow,
  userId: string,
  ipAddress: string | null,
): Promise<void> {
  await setTenantContext(tx, { organisationId: invitation.organisation_id, userId });
  // The invitation carries its sender's authority, so re-check it now: if the
  // inviter has since left, been removed or demoted below the invited role,
  // the invitation no longer grants anything.
  const [inviter] = await tx
    .select({ role: memberships.role })
    .from(invitations)
    .innerJoin(
      memberships,
      and(
        eq(memberships.organisationId, invitations.organisationId),
        eq(memberships.userId, invitations.invitedByUserId),
      ),
    )
    .where(eq(invitations.id, invitation.id))
    .limit(1)
    .for('share', { of: memberships });
  if (!inviter || !canAssignRole(inviter.role, invitation.role)) throw invalidInvitation();
  await assertRoomForMember(tx, invitation.organisation_id);
  const [accepted] = await tx
    .update(invitations)
    .set({
      acceptedAt: new Date(),
      acceptedByUserId: userId,
      tokenHash: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(invitations.id, invitation.id),
        eq(invitations.organisationId, invitation.organisation_id),
        isNull(invitations.acceptedAt),
        isNull(invitations.revokedAt),
      ),
    )
    .returning({ id: invitations.id });
  if (!accepted) throw invalidInvitation();
  await tx
    .insert(memberships)
    .values({ organisationId: invitation.organisation_id, userId, role: invitation.role })
    .onConflictDoNothing();
  // Following the emailed link proves the invitee controls the address.
  await tx
    .update(users)
    .set({ emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, now())` })
    .where(eq(users.id, userId));
  await recordAudit(tx, {
    organisationId: invitation.organisation_id,
    actorUserId: userId,
    action: 'invitation.accepted',
    targetType: 'invitation',
    targetId: invitation.id,
    metadata: { role: invitation.role },
    ipAddress,
  });
}

export async function invitationRoutes(app: FastifyInstance): Promise<void> {
  const limit = {
    config: { rateLimit: { max: app.config.AUTH_RATE_LIMIT_PER_MINUTE, timeWindow: '1 minute' } },
  };

  app.post('/api/invitations/preview', limit, async (request) => {
    const { token } = parseInput(invitationTokenSchema, request.body);
    const invitation = await findUsableInvitation(app.db, token);
    const [existing] = await app.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, invitation.email))
      .limit(1);
    const preview: InvitationPreview = {
      organisationName: invitation.organisation_name,
      email: invitation.email,
      role: invitation.role,
      inviterName: invitation.inviter_name,
      expiresAt: new Date(invitation.expires_at).toISOString(),
      accountExists: Boolean(existing),
    };
    return preview;
  });

  app.post('/api/invitations/accept', limit, async (request) => {
    const auth = await requireAuth(request);
    const { token } = parseInput(invitationTokenSchema, request.body);
    await app.db.transaction(async (tx) => {
      const invitation = await findUsableInvitation(tx, token);
      if (invitation.email !== auth.user.email) {
        throw new AppError(
          403,
          'INVITATION_EMAIL_MISMATCH',
          `This invitation was sent to a different email address. Sign in with that address to accept it.`,
        );
      }
      await acceptInto(tx, invitation, auth.user.id, clientMeta(request).ipAddress);
      await setActiveOrganisation(tx, auth.sessionId, invitation.organisation_id);
    });
    const refreshed = await getAuthAfterChange(app, request);
    return buildMeResponse(app, refreshed);
  });

  app.post('/api/invitations/accept-new', limit, async (request, reply) => {
    const input = parseInput(acceptInvitationNewAccountSchema, request.body);
    const meta = clientMeta(request);
    const passwordHash = await hashPassword(input.password);
    const previous = await getAuth(request);

    let session: { token: string; expiresAt: Date };
    try {
      session = await app.db.transaction(async (tx) => {
        const invitation = await findUsableInvitation(tx, input.token);
        if (previous) await deleteSession(tx, previous.sessionId);
        const [user] = await tx
          .insert(users)
          .values({ email: invitation.email, name: input.name, passwordHash })
          .returning({ id: users.id });
        if (!user) throw new Error('User insert returned no row');
        await acceptInto(tx, invitation, user.id, meta.ipAddress);
        await recordAudit(tx, {
          organisationId: invitation.organisation_id,
          actorUserId: user.id,
          action: 'auth.registered',
          targetType: 'user',
          targetId: user.id,
          metadata: { via: 'invitation' },
          ipAddress: meta.ipAddress,
        });
        return createSession(tx, {
          userId: user.id,
          activeOrganisationId: invitation.organisation_id,
          ttlDays: app.config.SESSION_TTL_DAYS,
          absoluteTtlDays: app.config.SESSION_ABSOLUTE_TTL_DAYS,
          ...meta,
        });
      });
    } catch (err) {
      if (isUniqueViolation(err, 'users_email_key')) {
        throw new AppError(
          409,
          'ACCOUNT_EXISTS',
          'You already have a Mailora account. Sign in to accept this invitation.',
        );
      }
      throw err;
    }

    setSessionCookie(reply, session.token, session.expiresAt);
    const auth = await resolveSession(app.db, session.token, app.config.SESSION_TTL_DAYS);
    if (!auth) throw new Error('Session not found immediately after creation');
    reply.code(201);
    return buildMeResponse(app, auth);
  });
}

/** Re-read the caller's session after it changed within this request. */
async function getAuthAfterChange(
  app: FastifyInstance,
  request: Parameters<typeof requireAuth>[0],
) {
  const cookieAuth = await requireAuth(request);
  return {
    ...cookieAuth,
    activeOrganisationId: await activeOrganisation(app.db, cookieAuth.sessionId),
  };
}

async function activeOrganisation(db: Database, sessionId: string): Promise<string | null> {
  const result = await db.execute<{ active_organisation_id: string | null }>(
    sql`select active_organisation_id from sessions where id = ${sessionId}`,
  );
  return result.rows[0]?.active_organisation_id ?? null;
}
