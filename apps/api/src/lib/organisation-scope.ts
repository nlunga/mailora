import { and, eq } from 'drizzle-orm';
import { hasPermission, type OrganisationRole, type Permission } from '@mailora/shared';
import type { Database, Transaction } from '../db/client.js';
import { memberships, organisations, users } from '../db/schema/index.js';
import { setTenantContext, withTenant } from '../db/tenant.js';
import { AppError, forbidden } from './errors.js';
import type { AuthContext } from '../modules/auth/sessions.js';

export interface OrganisationScope {
  tx: Transaction;
  organisationId: string;
  role: OrganisationRole;
  userId: string;
}

/**
 * Run `fn` for the caller's active organisation after checking, inside the same
 * RLS-scoped transaction, that the caller is still a member, that the
 * organisation is active, and that their current role grants `permission`.
 * Membership is re-read on every request so role changes and removals take
 * effect immediately.
 */
export async function inActiveOrganisation<T>(
  db: Database,
  auth: AuthContext,
  permission: Permission,
  fn: (scope: OrganisationScope) => Promise<T>,
): Promise<T> {
  const organisationId = auth.activeOrganisationId;
  if (!organisationId) {
    throw new AppError(409, 'NO_ACTIVE_ORGANISATION', 'Choose or create an organisation first.');
  }
  // Verify membership with a user-only context first. The organisation becomes
  // the RLS context only once the caller is known to belong to it, so no code
  // ever runs with RLS rights over an organisation the caller is not in.
  return withTenant(db, { organisationId: null, userId: auth.user.id }, async (tx) => {
    const { role, requireMfa } = await membershipOf(tx, organisationId, auth.user.id);
    // The organisation asks every member for two-factor sign-in (AUD-400).
    if (requireMfa && !auth.user.mfaEnabled) throw mfaRequired();
    if (!hasPermission(role, permission)) throw forbidden();
    await setTenantContext(tx, { organisationId, userId: auth.user.id });
    return fn({ tx, organisationId, role, userId: auth.user.id });
  });
}

/**
 * Like `inActiveOrganisation`, for work done later on someone's behalf (the
 * worker building their export): their membership, the organisation's
 * two-factor requirement, a lock on their account and every permission are
 * checked again, in the transaction that does the work.
 */
export async function asMember<T>(
  db: Database,
  who: { organisationId: string; userId: string },
  permissions: readonly Permission[],
  fn: (scope: OrganisationScope) => Promise<T>,
): Promise<T> {
  return withTenant(db, { organisationId: null, userId: who.userId }, async (tx) => {
    const { role, requireMfa } = await membershipOf(tx, who.organisationId, who.userId);
    const [user] = await tx
      .select({ mfaEnabledAt: users.mfaEnabledAt, lockedAt: users.lockedAt })
      .from(users)
      .where(eq(users.id, who.userId))
      .limit(1);
    if (!user || user.lockedAt) throw forbidden('This account is locked.');
    if (requireMfa && !user.mfaEnabledAt) throw mfaRequired();
    if (!permissions.every((p) => hasPermission(role, p))) throw forbidden();
    await setTenantContext(tx, who);
    return fn({ tx, organisationId: who.organisationId, role, userId: who.userId });
  });
}

/**
 * The caller's role in `organisationId`, or a 403 if they are not a member or
 * the organisation is suspended. Needs a tenant context carrying `userId`.
 */
export async function requireMembership(
  tx: Transaction,
  organisationId: string,
  userId: string,
): Promise<OrganisationRole> {
  return (await membershipOf(tx, organisationId, userId)).role;
}

export const mfaRequired = () =>
  new AppError(
    403,
    'MFA_REQUIRED',
    'This organisation asks everyone to use two-factor sign-in. Turn it on in your account settings.',
  );

async function membershipOf(
  tx: Transaction,
  organisationId: string,
  userId: string,
): Promise<{ role: OrganisationRole; requireMfa: boolean }> {
  const [membership] = await tx
    .select({
      role: memberships.role,
      status: organisations.status,
      requireMfa: organisations.requireMfa,
    })
    .from(memberships)
    .innerJoin(organisations, eq(organisations.id, memberships.organisationId))
    .where(and(eq(memberships.organisationId, organisationId), eq(memberships.userId, userId)))
    .limit(1);
  // Same answer for "does not exist" and "not yours": do not confirm ids.
  if (!membership) throw forbidden('You are not a member of this organisation.');
  if (membership.status !== 'active') {
    throw new AppError(403, 'ORGANISATION_SUSPENDED', 'This organisation is suspended.');
  }
  return { role: membership.role, requireMfa: membership.requireMfa };
}
