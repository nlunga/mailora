import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderRoutes, routeFetch } from '../../test-utils';
import ResetPasswordPage from './ResetPasswordPage';

const TOKEN = 'R'.repeat(43);
function open(withToken = true) {
  window.history.replaceState(
    null,
    '',
    withToken ? `/reset-password?token=${TOKEN}` : '/reset-password',
  );
  return renderRoutes(
    [{ path: '/reset-password', element: <ResetPasswordPage /> }],
    '/reset-password',
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('ResetPasswordPage', () => {
  it('checks the confirmation matches before calling the API', async () => {
    const fetchMock = routeFetch({});
    open();
    await userEvent.type(screen.getByLabelText('New password'), 'a-long-enough-passphrase');
    await userEvent.type(screen.getByLabelText('Confirm new password'), 'something-else-entirely');
    await userEvent.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findByText('The passwords do not match')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('submits the token and new password, then confirms sign-out everywhere', async () => {
    const fetchMock = routeFetch({
      'POST /api/auth/password-reset/confirm': () => ({
        status: 200,
        body: { status: 'password_changed' },
      }),
    });
    open();
    await userEvent.type(screen.getByLabelText('New password'), 'a-long-enough-passphrase');
    await userEvent.type(screen.getByLabelText('Confirm new password'), 'a-long-enough-passphrase');
    await userEvent.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findByText(/signed out on every device/)).toBeInTheDocument();
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]!.body))).toEqual({
      token: TOKEN,
      password: 'a-long-enough-passphrase',
    });
  });

  it('shows the API message for an expired link', async () => {
    routeFetch({
      'POST /api/auth/password-reset/confirm': () => ({
        status: 400,
        body: { error: { code: 'TOKEN_INVALID', message: 'This link is invalid or has expired.' } },
      }),
    });
    open();
    await userEvent.type(screen.getByLabelText('New password'), 'a-long-enough-passphrase');
    await userEvent.type(screen.getByLabelText('Confirm new password'), 'a-long-enough-passphrase');
    await userEvent.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('invalid or has expired');
  });

  it('explains a link with no token', () => {
    open(false);
    expect(screen.getByRole('alert')).toHaveTextContent('incomplete');
  });
});
