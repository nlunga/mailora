import { describe, expect, it } from 'vitest';
import {
  ORGANISATION_ROLES,
  PERMISSIONS,
  canAssignRole,
  hasPermission,
  isOrganisationRole,
  permissionsFor,
} from './permissions.js';

describe('permissions', () => {
  it('pairs automation permissions with the ones their routes also check', () => {
    // Publishing starts sending and run history lists people: the routes also
    // check campaigns:send and contacts:read. Every role today has both, so those
    // checks cannot be reached; a role that breaks this pairing needs route tests.
    for (const role of ORGANISATION_ROLES) {
      if (hasPermission(role, 'automations:write')) {
        expect(hasPermission(role, 'campaigns:send'), role).toBe(true);
      }
      if (hasPermission(role, 'automations:read')) {
        expect(hasPermission(role, 'contacts:read'), role).toBe(true);
      }
    }
  });

  it('grants owners every permission', () => {
    expect(permissionsFor('owner')).toEqual([...PERMISSIONS]);
  });

  it('gives every role read access to the organisation', () => {
    for (const role of ORGANISATION_ROLES) {
      expect(hasPermission(role, 'organisation:read')).toBe(true);
    }
  });

  it('keeps read-only users from writing anything', () => {
    const writes = permissionsFor('read_only').filter((p) => !p.endsWith(':read'));
    expect(writes).toEqual([]);
  });

  it('reserves billing management and deletion for owners', () => {
    for (const role of ORGANISATION_ROLES.filter((r) => r !== 'owner')) {
      expect(hasPermission(role, 'billing:manage')).toBe(false);
      expect(hasPermission(role, 'organisation:delete')).toBe(false);
    }
  });

  it('only lets campaign-capable roles send campaigns', () => {
    const senders = ORGANISATION_ROLES.filter((r) => hasPermission(r, 'campaigns:send'));
    expect(senders).toEqual(['owner', 'admin', 'marketing_manager', 'campaign_manager']);
  });

  it('lets designers edit templates but not send or touch contacts', () => {
    expect(hasPermission('designer', 'templates:write')).toBe(true);
    expect(hasPermission('designer', 'campaigns:send')).toBe(false);
    expect(hasPermission('designer', 'contacts:write')).toBe(false);
  });

  it('makes each role a superset of read-only', () => {
    const base = permissionsFor('read_only');
    for (const role of ORGANISATION_ROLES) {
      for (const p of base) expect(hasPermission(role, p)).toBe(true);
    }
  });

  describe('canAssignRole', () => {
    it('lets only owners create owners', () => {
      expect(canAssignRole('owner', 'owner')).toBe(true);
      expect(canAssignRole('admin', 'owner')).toBe(false);
    });

    it('lets admins assign non-owner roles', () => {
      expect(canAssignRole('admin', 'admin')).toBe(true);
      expect(canAssignRole('admin', 'read_only')).toBe(true);
    });

    it('denies members without members:manage', () => {
      expect(canAssignRole('marketing_manager', 'read_only')).toBe(false);
      expect(canAssignRole('read_only', 'read_only')).toBe(false);
    });
  });

  it('validates role strings', () => {
    expect(isOrganisationRole('admin')).toBe(true);
    expect(isOrganisationRole('super_admin')).toBe(false);
    expect(isOrganisationRole(undefined)).toBe(false);
  });
});
