import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { permissionsFor, type MeResponse, type OrganisationRole } from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../test-utils';
import TeamPage from './TeamPage';

function meAs(role: OrganisationRole, emailVerified = true): MeResponse {
  return {
    user: {
      id: 'u1',
      name: 'Me',
      email: 'me@example.com',
      emailVerified,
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

function open(role: OrganisationRole, emailVerified = true) {
  routeFetch({
    'GET /api/auth/me': () => ({ status: 200, body: meAs(role, emailVerified) }),
    'GET /api/organisation/members': () => ({
      status: 200,
      body: {
        members: [
          {
            userId: 'u1',
            name: 'Me',
            email: 'me@example.com',
            role,
            joinedAt: '2026-01-01T00:00:00Z',
          },
          {
            userId: 'u2',
            name: 'Olive',
            email: 'o@example.com',
            role: 'owner',
            joinedAt: '2026-01-01T00:00:00Z',
          },
        ],
      },
    }),
    'GET /api/organisation/invitations': () => ({ status: 200, body: { invitations: [] } }),
  });
  renderRoutes([{ path: '/team', element: <TeamPage /> }], '/team', (client) =>
    client.setQueryData(['me'], meAs(role, emailVerified)),
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('TeamPage', () => {
  it('only offers roles the current user may assign', async () => {
    open('admin');
    const select = await screen.findByLabelText('Role');
    const values = within(select)
      .getAllByRole('option')
      .map((o) => (o as HTMLOptionElement).value);
    expect(values).not.toContain('owner');
    expect(values).toContain('admin');
    // Admins cannot edit or remove an owner.
    expect(await screen.findByText('Olive')).toBeInTheDocument();
    expect(screen.queryByLabelText('Role for Olive')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove Olive' })).not.toBeInTheDocument();
  });

  it('lets owners assign the owner role', async () => {
    open('owner');
    const select = await screen.findByLabelText('Role');
    expect(within(select).getByRole('option', { name: 'Organisation Owner' })).toBeInTheDocument();
    expect(await screen.findByLabelText('Role for Olive')).toBeInTheDocument();
  });

  it('asks unverified users to verify before inviting', async () => {
    open('owner', false);
    expect(
      await screen.findByText(/Verify your email address to invite teammates/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send invitation' })).not.toBeInTheDocument();
  });

  it('hides management for members without members:manage', async () => {
    open('analyst');
    expect(await screen.findByText('Olive')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Invite a teammate' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Role for Olive')).not.toBeInTheDocument();
  });

  it('loads more members when there are more than one page', async () => {
    const member = (n: number) => ({
      userId: `u${n}`,
      name: `Member ${n}`,
      email: `m${n}@example.com`,
      role: 'read_only',
      joinedAt: '2026-01-01T00:00:00Z',
    });
    routeFetch({
      'GET /api/auth/me': () => ({ status: 200, body: meAs('owner') }),
      'GET /api/organisation/members': () => ({
        status: 200,
        body: { members: [member(1)], nextCursor: 'NEXT' },
      }),
      'GET /api/organisation/members?cursor=NEXT': () => ({
        status: 200,
        body: { members: [member(2)], nextCursor: null },
      }),
      'GET /api/organisation/invitations': () => ({ status: 200, body: { invitations: [] } }),
    });
    renderRoutes([{ path: '/team', element: <TeamPage /> }], '/team', (client) =>
      client.setQueryData(['me'], meAs('owner')),
    );
    expect(await screen.findByText('Member 1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Load more members' }));
    expect(await screen.findByText('Member 2')).toBeInTheDocument();
    expect(screen.getByText('Member 1')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Load more members' })).not.toBeInTheDocument();
  });
});
