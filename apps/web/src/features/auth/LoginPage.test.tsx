import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import LoginPage from './LoginPage';

function renderLogin() {
  const router = createMemoryRouter(
    [
      { path: '/login', element: <LoginPage /> },
      { path: '/app', element: <p>App home</p> },
    ],
    { initialEntries: ['/login'] },
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

function mockFetch(status: number, body: unknown) {
  const fn = vi.fn().mockResolvedValue(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe('LoginPage', () => {
  it('validates fields before calling the API', async () => {
    const fetchMock = mockFetch(200, {});
    renderLogin();
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Enter a valid email address')).toBeInTheDocument();
    expect(screen.getByLabelText('Email')).toHaveAttribute('aria-invalid', 'true');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows the API error when credentials are rejected', async () => {
    mockFetch(401, {
      error: { code: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect.' },
    });
    renderLogin();
    await userEvent.type(screen.getByLabelText('Email'), 'ada@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'wrong');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Email or password is incorrect.');
  });

  it('sends normalised credentials and navigates on success', async () => {
    const fetchMock = mockFetch(200, {
      user: { id: 'u1', name: 'Ada', email: 'ada@example.com', emailVerified: false },
      organisations: [],
      activeOrganisation: null,
    });
    const router = renderLogin();
    await userEvent.type(screen.getByLabelText('Email'), ' Ada@Example.com ');
    await userEvent.type(screen.getByLabelText('Password'), 'a-long-enough-passphrase');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('App home')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/app');
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/auth/login');
    expect(JSON.parse(init.body)).toEqual({
      email: 'ada@example.com',
      password: 'a-long-enough-passphrase',
    });
  });

  it('asks for the code when two-factor sign-in is on, and signs in with it', async () => {
    const me = {
      user: { id: 'u1', name: 'Ada', email: 'ada@example.com', emailVerified: true },
      organisations: [],
      activeOrganisation: null,
    };
    const fetchMock = vi.fn(async (url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as { code?: string };
      const json = (status: number, payload: unknown) =>
        new Response(JSON.stringify(payload), {
          status,
          headers: { 'Content-Type': 'application/json' },
        });
      if (url === '/api/auth/login') return json(200, { status: 'mfa_required' });
      if (body.code === '123456') return json(200, me);
      return json(400, {
        error: {
          code: 'VALIDATION_FAILED',
          message: 'That code is not right.',
          fieldErrors: { code: ['That code is not right.'] },
        },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const router = renderLogin();
    await userEvent.type(screen.getByLabelText('Email'), 'ada@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'a-long-enough-passphrase');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    const code = await screen.findByLabelText('Authentication code');
    expect(screen.getByText(/recovery codes instead/)).toBeInTheDocument();
    await userEvent.type(code, '000000');
    await userEvent.click(screen.getByRole('button', { name: 'Verify' }));
    expect(
      await screen.findByText('That code is not right.', { selector: 'p' }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
    await userEvent.clear(code);
    await userEvent.type(code, '123456');
    await userEvent.click(screen.getByRole('button', { name: 'Verify' }));
    expect(await screen.findByText('App home')).toBeInTheDocument();
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      '/api/auth/login',
      '/api/auth/mfa',
      '/api/auth/mfa',
    ]);
  });

  it('goes back to the password when the code step has timed out', async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url === '/api/auth/login'
        ? new Response(JSON.stringify({ status: 'mfa_required' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        : new Response(
            JSON.stringify({
              error: {
                code: 'MFA_CHALLENGE_INVALID',
                message: 'Your sign-in timed out. Sign in again.',
              },
            }),
            { status: 400, headers: { 'Content-Type': 'application/json' } },
          ),
    );
    vi.stubGlobal('fetch', fetchMock);
    renderLogin();
    await userEvent.type(screen.getByLabelText('Email'), 'ada@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'a-long-enough-passphrase');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await userEvent.type(await screen.findByLabelText('Authentication code'), '123456');
    await userEvent.click(screen.getByRole('button', { name: 'Verify' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Your sign-in timed out');
    expect(screen.getByLabelText('Password')).toHaveValue('');
    expect(screen.getByLabelText('Email')).toHaveValue('ada@example.com');
  });
});
