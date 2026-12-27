import { randomUUID } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import type { OrganisationSummary } from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import { memberships, organisations } from '../../db/schema/index.js';
import { setTenantContext } from '../../db/tenant.js';
import { recordAudit } from '../../lib/audit.js';
import { makeSlug } from '../../lib/slug.js';

/**
 * Create an organisation with `userId` as its owner. Re-scopes the transaction
 * to the new organisation, so call it last among tenant-scoped work in `tx`.
 */
export async function createOrganisationWithOwner(
  tx: Transaction,
  input: { name: string; userId: string; ipAddress: string | null },
): Promise<OrganisationSummary> {
  const id = randomUUID();
  await setTenantContext(tx, { organisationId: id, userId: input.userId });
  const slug = makeSlug(input.name);
  await tx.insert(organisations).values({ id, name: input.name, slug });
  await tx.insert(memberships).values({ organisationId: id, userId: input.userId, role: 'owner' });
  await recordAudit(tx, {
    organisationId: id,
    actorUserId: input.userId,
    action: 'organisation.created',
    targetType: 'organisation',
    targetId: id,
    metadata: { name: input.name },
    ipAddress: input.ipAddress,
  });
  return { id, name: input.name, slug, role: 'owner', requireMfa: false };
}

/** Suspended organisations the user belongs to (ADR-0017): named, so the app can say why. */
export function listSuspendedOrganisationsForUser(
  tx: Transaction,
  userId: string,
): Promise<{ id: string; name: string }[]> {
  return tx
    .select({ id: organisations.id, name: organisations.name })
    .from(memberships)
    .innerJoin(organisations, eq(organisations.id, memberships.organisationId))
    .where(and(eq(memberships.userId, userId), eq(organisations.status, 'suspended')))
    .orderBy(asc(organisations.name), asc(organisations.id));
}

/** Organisations the user belongs to. Requires a tenant context carrying `userId`. */
export function listOrganisationsForUser(
  tx: Transaction,
  userId: string,
): Promise<OrganisationSummary[]> {
  return tx
    .select({
      id: organisations.id,
      name: organisations.name,
      slug: organisations.slug,
      role: memberships.role,
      requireMfa: organisations.requireMfa,
    })
    .from(memberships)
    .innerJoin(organisations, eq(organisations.id, memberships.organisationId))
    .where(and(eq(memberships.userId, userId), eq(organisations.status, 'active')))
    .orderBy(asc(organisations.name), asc(organisations.id));
}
