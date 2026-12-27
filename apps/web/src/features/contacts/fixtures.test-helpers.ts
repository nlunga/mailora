import { permissionsFor, type MeResponse, type OrganisationRole } from '@mailora/shared';

export function meAs(role: OrganisationRole): MeResponse {
  return {
    user: {
      id: 'u1',
      name: 'Me',
      email: 'me@example.com',
      emailVerified: true,
      pendingEmail: null,
      mfaEnabled: false,
    },
    organisations: [{ id: 'o1', name: 'Acme', slug: 'acme', role, requireMfa: false }],
    activeOrganisation: {
      id: 'o1',
      name: 'Acme',
      slug: 'acme',
      requireMfa: false,
      role,
      permissions: permissionsFor(role),
    },
  };
}

export const AUDIENCE_ID = '11111111-1111-4111-8111-111111111111';
export const TAG_ID = '22222222-2222-4222-8222-222222222222';
export const FIELD_ID = '33333333-3333-4333-8333-333333333333';

export const audiencesBody = {
  audiences: [
    {
      id: AUDIENCE_ID,
      name: 'Newsletter',
      description: null,
      doubleOptIn: true,
      createdAt: '2026-01-01T00:00:00Z',
      counts: { subscribed: 3, pending: 1, unsubscribed: 0, bounced: 0, suppressed: 0 },
    },
  ],
};
export const tagsBody = { tags: [{ id: TAG_ID, name: 'VIP', contactCount: 1 }] };

export const SEGMENT_ID = '44444444-4444-4444-8444-444444444444';
export const segmentsBody = {
  segments: [
    {
      id: SEGMENT_ID,
      name: 'Big accounts',
      description: 'More than 50 seats',
      conditionCount: 1,
      problemCount: 0,
      lastCount: 12,
      lastCountedAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    },
  ],
};

export function contactSummary(n: number) {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    email: `person${n}@example.com`,
    firstName: `Person${n}`,
    lastName: null,
    emailStatus: 'active' as const,
    createdAt: '2026-01-01T00:00:00Z',
    tags: [],
  };
}
