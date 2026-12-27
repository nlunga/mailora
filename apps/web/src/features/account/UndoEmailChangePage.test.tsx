import { fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderRoutes, routeFetch } from '../../test-utils';
import UndoEmailChangePage from './UndoEmailChangePage';

const TOKEN = 'U'.repeat(43);

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

function open(answer: { status: number; body: unknown }) {
  const sent: unknown[] = [];
  routeFetch({
    'GET /api/auth/me': () => ({ status: 401, body: { error: { code: 'UNAUTHENTICATED' } } }),
    'POST /api/auth/email-change/undo': (body) => {
      sent.push(body);
      return answer;
    },
  });
  window.history.replaceState(null, '', `/undo-email-change?token=${TOKEN}`);
  renderRoutes(
    [{ path: '/undo-email-change', element: <UndoEmailChangePage /> }],
    '/undo-email-change',
  );
  return { sent };
}

describe('UndoEmailChangePage (AUD-387)', () => {
  it('puts the address back only when asked, and says to choose a new password', async () => {
    const { sent } = open({
      status: 200,
      body: { status: 'email_restored', email: 'me@example.com', mfaTurnedOff: false },
    });
    // Opening the page sends nothing (a mail scanner may open it).
    await new Promise((r) => setTimeout(r, 20));
    expect(sent).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Put my address back' }));
    expect(await screen.findByText('me@example.com')).toBeInTheDocument();
    expect(screen.getByText(/choose a new password/)).toBeInTheDocument();
    expect(sent).toEqual([{ token: TOKEN }]);
    expect(window.location.search).toBe('');
    expect(screen.queryByText(/Two-factor sign-in/)).not.toBeInTheDocument();
  });

  it('says when two-factor sign-in was turned off by the undo', async () => {
    open({
      status: 200,
      body: { status: 'email_restored', email: 'me@example.com', mfaTurnedOff: true },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Put my address back' }));
    expect(await screen.findByText(/Two-factor sign-in, turned on around/)).toBeInTheDocument();
  });

  it('shows why a used or expired link failed', async () => {
    open({
      status: 400,
      body: {
        error: { code: 'TOKEN_INVALID', message: 'This link is invalid, used or has expired.' },
      },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Put my address back' }));
    expect(
      await screen.findByText('This link is invalid, used or has expired.'),
    ).toBeInTheDocument();
  });
});
