/**
 * Organisation-level role-based access control.
 *
 * This module is the single source of truth for what each organisation role may do.
 * The API enforces it on every protected route; the web app uses it only to hide
 * controls the user cannot use. Frontend checks are never a security boundary.
 *
 * Platform super-administration is deliberately NOT an organisation role: it is a
 * separate, audited capability (see docs/SECURITY_STRATEGY.md).
 */

export const ORGANISATION_ROLES = [
  'owner',
  'admin',
  'marketing_manager',
  'campaign_manager',
  'designer',
  'analyst',
  'read_only',
] as const;

export type OrganisationRole = (typeof ORGANISATION_ROLES)[number];

export const ROLE_LABELS: Record<OrganisationRole, string> = {
  owner: 'Organisation Owner',
  admin: 'Administrator',
  marketing_manager: 'Marketing Manager',
  campaign_manager: 'Campaign Manager',
  designer: 'Designer',
  analyst: 'Analyst',
  read_only: 'Read-only User',
};

export const PERMISSIONS = [
  'organisation:read',
  'organisation:update',
  'organisation:delete',
  'members:read',
  'members:manage',
  'billing:read',
  'billing:manage',
  'audit:read',
  'contacts:read',
  'contacts:write',
  'contacts:import',
  'contacts:export',
  'templates:read',
  'templates:write',
  'campaigns:read',
  'campaigns:write',
  'campaigns:send',
  'automations:read',
  'automations:write',
  'analytics:read',
  'deliverability:read',
  'deliverability:manage',
  'integrations:read',
  'integrations:manage',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const READ_ONLY: readonly Permission[] = [
  'organisation:read',
  'members:read',
  'contacts:read',
  'templates:read',
  'campaigns:read',
  'automations:read',
  'analytics:read',
  'deliverability:read',
];

const ANALYST: readonly Permission[] = [...READ_ONLY, 'contacts:export', 'integrations:read'];

const DESIGNER: readonly Permission[] = [...READ_ONLY, 'templates:write'];

const CAMPAIGN_MANAGER: readonly Permission[] = [
  ...READ_ONLY,
  'templates:write',
  'campaigns:write',
  'campaigns:send',
];

const MARKETING_MANAGER: readonly Permission[] = [
  ...CAMPAIGN_MANAGER,
  'contacts:write',
  'contacts:import',
  'contacts:export',
  'automations:write',
  'integrations:read',
];

const ADMIN: readonly Permission[] = [
  ...MARKETING_MANAGER,
  'organisation:update',
  'members:manage',
  'billing:read',
  'audit:read',
  'deliverability:manage',
  'integrations:manage',
];

const OWNER: readonly Permission[] = [...ADMIN, 'billing:manage', 'organisation:delete'];

const ROLE_PERMISSIONS: Record<OrganisationRole, ReadonlySet<Permission>> = {
  owner: new Set(OWNER),
  admin: new Set(ADMIN),
  marketing_manager: new Set(MARKETING_MANAGER),
  campaign_manager: new Set(CAMPAIGN_MANAGER),
  designer: new Set(DESIGNER),
  analyst: new Set(ANALYST),
  read_only: new Set(READ_ONLY),
};

export function isOrganisationRole(value: unknown): value is OrganisationRole {
  return typeof value === 'string' && (ORGANISATION_ROLES as readonly string[]).includes(value);
}

export function hasPermission(role: OrganisationRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].has(permission);
}

export function permissionsFor(role: OrganisationRole): Permission[] {
  return PERMISSIONS.filter((p) => ROLE_PERMISSIONS[role].has(p));
}

/**
 * Whether a member holding `actorRole` may grant `targetRole` to someone.
 * Only owners can create other owners; administrators can grant any lower role.
 */
export function canAssignRole(actorRole: OrganisationRole, targetRole: OrganisationRole): boolean {
  if (!hasPermission(actorRole, 'members:manage')) return false;
  if (targetRole === 'owner') return actorRole === 'owner';
  return true;
}
