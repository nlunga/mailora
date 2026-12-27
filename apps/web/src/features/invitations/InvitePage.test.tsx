import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InvitationPreview, MeResponse } from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../test-utils';
import InvitePage from './InvitePage';

const TOKEN = 'T'.repeat(43);
const preview: InvitationPreview = {
  organisationName: 'Acme',
  email: 'new@example.com',
  role: 'designer',
  inviterName: 'Olive',
  expiresAt: '2030-01-01T00:00:00.000Z',
  accountExists: false,
};
const me = (email: string): MeResponse => ({
  user: {
    id: 'u1',
    name: 'Someone',
    email,
    emailVerified: true,
    pendingEmail: null,
    mfaEnabled: false,
  },
  organisations: [],
  activeOrganisation: null,
});

function open() {
  window.history.replaceState(null, '', `/invite?token=${TOKEN}`);
  return renderRoutes(
    [
      { path: '/invite', element: <InvitePage /> },
      { path: '/app', element: <p>App home</p> },
      { path: '/login', element: <p>Login page</p> },
    ],
    '/invite',
  );
}

afterEach(() => {
  sessionStorage.clear();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('InvitePage', () => {
  it('offers account creation to a new invitee and joins on submit', async () => {
    const fetchMock = routeFetch({
      'GET /api/auth/me': () => ({
        status: 401,
        body: { error: { code: 'UNAUTHENTICATED', message: 'x' } },
      }),
      'POST /api/invitations/preview': () => ({ status: 200, body: preview }),
      'POST /api/invitations/accept-new': () => ({ status: 201, body: me('new@example.com') }),
    });
    open();
    expect(await screen.findByRole('heading', { name: 'Join Acme' })).toBeInTheDocument();
    expect(screen.getByLabelText('Email')).toHaveValue('new@example.com');
    await userEvent.type(screen.getByLabelText('Your name'), 'Nia New');
    await userEvent.type(screen.getByLabelText('Password'), 'a-long-enough-passphrase');
    await userEvent.click(screen.getByRole('button', { name: 'Create account and join' }));
    expect(await screen.findByText('App home')).toBeInTheDocument();
    const call = fetchMock.mock.calls.find(([url]) => url === '/api/invitations/accept-new');
    expect(JSON.parse(String(call![1]!.body))).toEqual({
      token: TOKEN,
      name: 'Nia New',
      password: 'a-long-enough-passphrase',
    });
  });

  it('asks an existing account holder to sign in, carrying the invitation through', async () => {
    routeFetch({
      'GET /api/auth/me': () => ({
        status: 401,
        body: { error: { code: 'UNAUTHENTICATED', message: 'x' } },
      }),
      'POST /api/invitations/preview': () => ({
        status: 200,
        body: { ...preview, accountExists: true },
      }),
    });
    open();
    const link = await screen.findByRole('link', { name: 'Sign in to accept' });
    // The token is carried in sessionStorage, never in the sign-in URL.
    expect(link).toHaveAttribute('href', `/login?next=${encodeURIComponent('/invite')}`);
    expect(sessionStorage.getItem('mailora.pendingInvitation')).toBe(TOKEN);
  });

  it('resumes from the stored token after a sign-in detour and forgets it once accepted', async () => {
    sessionStorage.setItem('mailora.pendingInvitation', TOKEN);
    const fetchMock = routeFetch({
      'GET /api/auth/me': () => ({ status: 200, body: me('new@example.com') }),
      'POST /api/invitations/preview': () => ({ status: 200, body: preview }),
      'POST /api/invitations/accept': () => ({ status: 200, body: me('new@example.com') }),
    });
    window.history.replaceState(null, '', '/invite');
    renderRoutes(
      [
        { path: '/invite', element: <InvitePage /> },
        { path: '/app', element: <p>App home</p> },
      ],
      '/invite',
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Accept invitation' }));
    expect(await screen.findByText('App home')).toBeInTheDocument();
    const call = fetchMock.mock.calls.find(([url]) => url === '/api/invitations/accept');
    expect(JSON.parse(String(call![1]!.body))).toEqual({ token: TOKEN });
    expect(sessionStorage.getItem('mailora.pendingInvitation')).toBeNull();
  });

  it('does not offer acceptance to a different signed-in account', async () => {
    routeFetch({
      'GET /api/auth/me': () => ({ status: 200, body: me('other@example.com') }),
      'POST /api/invitations/preview': () => ({ status: 200, body: preview }),
    });
    open();
    expect(await screen.findByText(/You're signed in as/)).toHaveTextContent('other@example.com');
    expect(screen.queryByRole('button', { name: 'Accept invitation' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign out and continue' })).toBeInTheDocument();
  });

  it('lets the matching signed-in user accept', async () => {
    routeFetch({
      'GET /api/auth/me': () => ({ status: 200, body: me('new@example.com') }),
      'POST /api/invitations/preview': () => ({ status: 200, body: preview }),
      'POST /api/invitations/accept': () => ({ status: 200, body: me('new@example.com') }),
    });
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Accept invitation' }));
    expect(await screen.findByText('App home')).toBeInTheDocument();
  });

  it('explains an invalid invitation', async () => {
    routeFetch({
      'GET /api/auth/me': () => ({
        status: 401,
        body: { error: { code: 'UNAUTHENTICATED', message: 'x' } },
      }),
      'POST /api/invitations/preview': () => ({
        status: 404,
        body: {
          error: { code: 'INVITATION_INVALID', message: 'This invitation is no longer valid.' },
        },
      }),
    });
    open();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This invitation is no longer valid.',
    );
  });
});
