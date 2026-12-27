import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MeResponse } from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../test-utils';
import { meAs } from '../contacts/fixtures.test-helpers';
import AccountPage from './AccountPage';

afterEach(() => vi.unstubAllGlobals());

const NEW_PASSWORD = 'another-long-passphrase';

function open(me: MeResponse = meAs('read_only')) {
  let current = me;
  const sent: Array<{ route: string; body: unknown }> = [];
  routeFetch({
    'GET /api/auth/me': () => ({ status: 200, body: current }),
    'PATCH /api/account/profile': (body) => {
      sent.push({ route: 'profile', body });
      current = { ...current, user: { ...current.user, name: (body as { name: string }).name } };
      return { status: 200, body: current };
    },
    'POST /api/account/password': (body) => {
      sent.push({ route: 'password', body });
      const b = body as { currentPassword: string };
      if (b.currentPassword !== 'the-right-password')
        return {
          status: 400,
          body: {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Your current password is incorrect.',
              fieldErrors: { currentPassword: ['Your current password is incorrect.'] },
            },
          },
        };
      return { status: 200, body: { status: 'password_changed' } };
    },
    'POST /api/account/email': (body) => {
      sent.push({ route: 'email', body });
      const pendingEmail = (body as { email: string }).email;
      current = { ...current, user: { ...current.user, pendingEmail } };
      return { status: 202, body: { status: 'sent' } };
    },
    'DELETE /api/account/email': () => {
      sent.push({ route: 'cancel', body: null });
      current = { ...current, user: { ...current.user, pendingEmail: null } };
      return { status: 204 };
    },
  });
  renderRoutes(
    [{ path: '/app/settings/account', element: <AccountPage /> }],
    '/app/settings/account',
    (c) => c.setQueryData(['me'], me),
  );
  return { sent };
}

describe('AccountPage', () => {
  it('saves a new name, for any role', async () => {
    const { sent } = open();
    const name = screen.getByLabelText('Your name');
    expect(screen.getByRole('button', { name: 'Save name' })).toBeDisabled();
    fireEvent.change(name, { target: { value: 'Ada King' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
    expect(await screen.findByText('Your name is saved.')).toBeInTheDocument();
    expect(sent).toEqual([{ route: 'profile', body: { name: 'Ada King' } }]);
  });

  it('checks the new password twice before sending, and shows a wrong current password', async () => {
    const { sent } = open();
    const fill = (current: string, next: string, again: string) => {
      fireEvent.change(screen.getAllByLabelText('Current password')[1]!, {
        target: { value: current },
      });
      fireEvent.change(screen.getByLabelText('New password'), { target: { value: next } });
      fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: again } });
      fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
    };
    fill('the-right-password', NEW_PASSWORD, 'something-else-entirely');
    expect(await screen.findByText('The passwords do not match')).toBeInTheDocument();
    fill('the-right-password', 'short', 'short');
    expect(await screen.findByText(/at least 12 characters/i)).toBeInTheDocument();
    expect(sent).toEqual([]);

    fill('not-the-password', NEW_PASSWORD, NEW_PASSWORD);
    expect(await screen.findByText('Your current password is incorrect.')).toBeInTheDocument();
    fill('the-right-password', NEW_PASSWORD, NEW_PASSWORD);
    expect(await screen.findByText(/your other sessions are signed out/)).toBeInTheDocument();
    expect(sent.at(-1)).toEqual({
      route: 'password',
      body: { currentPassword: 'the-right-password', newPassword: NEW_PASSWORD },
    });
  });

  it('asks for a new address, shows it waiting for confirmation, and cancels it', async () => {
    const { sent } = open();
    fireEvent.change(screen.getByLabelText('New email address'), {
      target: { value: 'me@example.com' },
    });
    fireEvent.change(screen.getAllByLabelText('Current password')[0]!, {
      target: { value: 'the-right-password' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send confirmation link' }));
    expect(await screen.findByText('This is already your email address.')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('New email address'), {
      target: { value: ' New@Example.com ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send confirmation link' }));
    expect(await screen.findByText(/Waiting for you to confirm/)).toBeInTheDocument();
    expect(screen.getByText('new@example.com')).toBeInTheDocument();
    expect(sent).toEqual([
      {
        route: 'email',
        body: { email: 'new@example.com', currentPassword: 'the-right-password' },
      },
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel change' }));
    await waitFor(() =>
      expect(screen.queryByText(/Waiting for you to confirm/)).not.toBeInTheDocument(),
    );
  });
});
