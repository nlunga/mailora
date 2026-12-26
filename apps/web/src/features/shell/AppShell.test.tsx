import { screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { permissionsFor, type MeResponse, type OrganisationRole } from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../test-utils';
import { AppShell } from './AppShell';

function meAs(role: OrganisationRole): MeResponse {
  return {
    user: { id: 'u1', name: 'Me', email: 'me@example.com', emailVerified: true },
    organisations: [{ id: 'o1', name: 'Acme', slug: 'acme', role }],
    activeOrganisation: {
      id: 'o1',
      name: 'Acme',
      slug: 'acme',
      role,
      permissions: permissionsFor(role),
    },
  };
}

function open(role: OrganisationRole, billing?: unknown) {
  routeFetch({
    'GET /api/auth/me': () => ({ status: 200, body: meAs(role) }),
    'GET /api/billing': () => ({ status: 200, body: billing }),
  });
  renderRoutes(
    [{ path: '/app', element: <AppShell />, children: [{ index: true, element: <p>Home</p> }] }],
    '/app',
    (client) => client.setQueryData(['me'], meAs(role)),
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('AppShell', () => {
  it('shows Billing only to people who can see it', async () => {
    open('analyst');
    expect(await screen.findByText('Home')).toBeInTheDocument();
    expect(screen.queryAllByRole('link', { name: 'Billing' })).toHaveLength(0);
  });

  it('warns owners about a failed payment anywhere in the app', async () => {
    open('owner', {
      status: 'past_due',
      meters: [],
    });
    expect((await screen.findAllByRole('link', { name: 'Billing' })).length).toBeGreaterThan(0);
    expect(await screen.findByText(/last payment for your plan failed/)).toBeInTheDocument();
  });
});
