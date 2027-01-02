import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LiveEmailStatus, MeResponse } from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../test-utils';
import { AdminLayout } from './AdminLayout';
import LiveEmailPage from './LiveEmailPage';

const me: MeResponse = {
  user: {
    id: 'u1',
    name: 'Root',
    email: 'root@example.com',
    emailVerified: true,
    pendingEmail: null,
    mfaEnabled: false,
  },
  organisations: [],
  activeOrganisation: null,
};
const off: LiveEmailStatus = {
  available: true,
  relay: 'smtp.relay.example',
  active: false,
  window: null,
};
const on: LiveEmailStatus = {
  ...off,
  active: true,
  window: {
    openedAt: '2026-12-29T10:00:00Z',
    expiresAt: '2026-12-29T11:00:00Z',
    closedAt: null,
    openedBy: 'root@example.com',
    reason: 'Checking Gmail',
    sent: 2,
    failed: 0,
    lastFailure: null,
  },
};

function open(first: LiveEmailStatus) {
  let status = first;
  const posted: unknown[] = [];
  routeFetch({
    'GET /api/auth/me': () => ({ status: 200, body: me }),
    'GET /api/admin/session': () => ({
      status: 200,
      body: { isAdmin: true, active: true, expiresAt: null },
    }),
    'GET /api/admin/live-email': () => ({ status: 200, body: status }),
    'POST /api/admin/live-email': (body) => {
      posted.push(body);
      status = on;
      return { status: 200, body: status };
    },
    'DELETE /api/admin/live-email': () => {
      status = off;
      return { status: 200, body: status };
    },
  });
  renderRoutes(
    [
      {
        path: '/admin',
        element: <AdminLayout />,
        children: [{ path: 'live-email', element: <LiveEmailPage /> }],
      },
    ],
    '/admin/live-email',
    (client) => client.setQueryData(['me'], me),
  );
  return posted;
}

afterEach(() => vi.unstubAllGlobals());

describe('real email from staging', () => {
  it('turns on only once everything is filled in, then warns on every page', async () => {
    const user = userEvent.setup();
    const posted = open(off);
    const button = await screen.findByRole('button', { name: 'Turn real email on' });
    await user.selectOptions(screen.getByLabelText('Turn off automatically after'), '60');
    await user.type(screen.getByLabelText(/Reason for the change/), 'Checking Gmail');
    await user.type(screen.getByLabelText('Authenticator code'), '123456');
    await user.type(screen.getByLabelText(/to confirm/), 'send real email');
    expect(button).toBeDisabled();
    await user.clear(screen.getByLabelText(/to confirm/));
    await user.type(screen.getByLabelText(/to confirm/), 'SEND REAL EMAIL');
    await user.click(button);
    expect(await screen.findByText('Real email is on.')).toBeInTheDocument();
    expect(posted).toEqual([
      { minutes: 60, reason: 'Checking Gmail', confirm: 'SEND REAL EMAIL', code: '123456' },
    ]);
    expect(screen.queryByRole('button', { name: 'Turn real email on' })).not.toBeInTheDocument();
  });

  it('chooses no duration in advance', async () => {
    open(off);
    expect(await screen.findByLabelText('Turn off automatically after')).toHaveValue('');
  });

  it('turns off with one click', async () => {
    const user = userEvent.setup();
    open(on);
    await user.click(await screen.findByRole('button', { name: 'Turn off now' }));
    await waitFor(() => expect(screen.queryByText('Real email is on.')).not.toBeInTheDocument());
  });

  it('cannot be turned on without a provider', async () => {
    open({ ...off, relay: null });
    expect(await screen.findByText(/No email provider is set up/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Turn real email on' })).not.toBeInTheDocument();
  });

  it('is not in the menu of a server that is not staging', async () => {
    open({ ...off, available: false, relay: null });
    expect(await screen.findByText(/not a staging server/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Real email' })).not.toBeInTheDocument();
  });
});
