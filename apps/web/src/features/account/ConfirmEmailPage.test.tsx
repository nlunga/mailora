import { fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderRoutes, routeFetch } from '../../test-utils';
import ConfirmEmailPage from './ConfirmEmailPage';

const TOKEN = 'C'.repeat(43);

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

function open(answer: { status: number; body: unknown }) {
  const sent: unknown[] = [];
  routeFetch({
    'GET /api/auth/me': () => ({ status: 401, body: { error: { code: 'UNAUTHENTICATED' } } }),
    'POST /api/auth/email-change/confirm': (body) => {
      sent.push(body);
      return answer;
    },
  });
  window.history.replaceState(null, '', `/confirm-email?token=${TOKEN}`);
  renderRoutes([{ path: '/confirm-email', element: <ConfirmEmailPage /> }], '/confirm-email');
  return { sent };
}

describe('ConfirmEmailPage', () => {
  it('confirms only when asked, with the token from the link, and removes it from the address bar', async () => {
    const { sent } = open({
      status: 200,
      body: { status: 'email_changed', email: 'new@example.com' },
    });
    // Opening the page sends nothing (a mail scanner may open it).
    await new Promise((r) => setTimeout(r, 20));
    expect(sent).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm new address' }));
    expect(await screen.findByText('new@example.com')).toBeInTheDocument();
    expect(sent).toEqual([{ token: TOKEN }]);
    expect(window.location.search).toBe('');
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login');
  });

  it('explains a link that no longer works', async () => {
    open({
      status: 409,
      body: {
        error: {
          code: 'EMAIL_TAKEN',
          message: 'Another account now uses this address. Choose a different one.',
        },
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm new address' }));
    expect(await screen.findByText(/Another account now uses this address/)).toBeInTheDocument();
  });
});
