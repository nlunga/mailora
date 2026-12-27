import { screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { permissionsFor, type MeResponse, type OrganisationRole } from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../test-utils';
import { AppShell } from './AppShell';

function meAs(role: OrganisationRole): MeResponse {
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

function open(
  role: OrganisationRole,
  billing?: unknown,
  platform: { status?: unknown; admin?: boolean } = {},
  me: MeResponse = meAs(role),
  path = '/app',
) {
  routeFetch({
    'GET /api/auth/me': () => ({ status: 200, body: me }),
    'GET /api/billing': () => ({ status: 200, body: billing }),
    'GET /api/platform/status': () => ({
      status: 200,
      body: platform.status ?? {
        maintenance: { enabled: false, message: '' },
        announcement: null,
        signupsEnabled: true,
      },
    }),
    'GET /api/admin/session': () => ({
      status: 200,
      body: { isAdmin: platform.admin ?? false, active: false, expiresAt: null },
    }),
  });
  renderRoutes(
    [
      {
        path: '/app',
        element: <AppShell />,
        children: [
          { index: true, element: <p>Home</p> },
          { path: 'settings/account', element: <p>Account settings</p> },
        ],
      },
    ],
    path,
    (client) => client.setQueryData(['me'], me),
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('AppShell', () => {
  it('asks for two-factor sign-in where the organisation requires it, except in account settings (AUD-400)', async () => {
    const required = meAs('analyst');
    required.activeOrganisation!.requireMfa = true;
    open('analyst', undefined, {}, required);
    expect(
      await screen.findByRole('heading', { name: 'Turn on two-factor sign-in' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Home')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to your account settings' })).toHaveAttribute(
      'href',
      '/app/settings/account',
    );
  });

  it('lets someone the organisation asks for two-factor reach their account settings (AUD-400)', async () => {
    const required = meAs('analyst');
    required.activeOrganisation!.requireMfa = true;
    open('analyst', undefined, {}, required, '/app/settings/account');
    expect(await screen.findByText('Account settings')).toBeInTheDocument();
  });

  it('shows pages as usual once two-factor sign-in is on (AUD-400)', async () => {
    const ready = meAs('analyst');
    ready.activeOrganisation!.requireMfa = true;
    ready.user.mfaEnabled = true;
    open('analyst', undefined, {}, ready);
    expect(await screen.findByText('Home')).toBeInTheDocument();
  });

  it('shows Billing only to people who can see it', async () => {
    open('analyst');
    expect(await screen.findByText('Home')).toBeInTheDocument();
    expect(screen.queryAllByRole('link', { name: 'Billing' })).toHaveLength(0);
    expect(screen.queryAllByRole('link', { name: 'Audit log' })).toHaveLength(0);
  });

  it('warns owners about a failed payment anywhere in the app', async () => {
    open('owner', {
      status: 'past_due',
      meters: [],
    });
    expect((await screen.findAllByRole('link', { name: 'Billing' })).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('link', { name: 'Audit log' })[0]).toHaveAttribute(
      'href',
      '/app/settings/audit',
    );
    expect(await screen.findByText(/last payment for your plan failed/)).toBeInTheDocument();
  });

  it('shows maintenance and the announcement above every page', async () => {
    open('analyst', undefined, {
      status: {
        maintenance: { enabled: true, message: 'Upgrading until 10:00' },
        announcement: { message: 'New editor next week', tone: 'info' },
        signupsEnabled: true,
      },
    });
    expect(await screen.findByText('Upgrading until 10:00')).toBeInTheDocument();
    expect(screen.getByText('New editor next week')).toBeInTheDocument();
  });

  it('links platform administrators to the admin portal, and nobody else', async () => {
    open('owner', { status: 'active', meters: [] }, { admin: true });
    expect((await screen.findAllByRole('link', { name: 'Platform admin' })).length).toBeGreaterThan(
      0,
    );
  });

  it('shows no admin link to customers', async () => {
    open('owner', { status: 'active', meters: [] });
    expect(await screen.findByText('Home')).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('link', { name: 'Platform admin' })).not.toBeInTheDocument();
  });
});
