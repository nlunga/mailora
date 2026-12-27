import { screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MeResponse } from '@mailora/shared';
import { renderRoutes } from '../../test-utils';
import VerifyEmailPage from './VerifyEmailPage';
import { useMe } from './session';

const TOKEN = 'V'.repeat(43);
const me = (emailVerified: boolean): MeResponse => ({
  user: {
    id: 'u1',
    name: 'Vera',
    email: 'v@example.com',
    emailVerified,
    pendingEmail: null,
    mfaEnabled: false,
  },
  organisations: [],
  activeOrganisation: null,
});
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function SessionProbe() {
  const { data } = useMe();
  return <p>verified={String(data?.user.emailVerified)}</p>;
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('VerifyEmailPage', () => {
  it('ends with the verified session even if the first session read answered late with stale data', async () => {
    let releaseFirstMe!: () => void;
    const firstMeHeld = new Promise<void>((r) => (releaseFirstMe = r));
    let meCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === '/api/auth/me') {
          meCalls += 1;
          if (meCalls === 1) {
            // Answered by the server before verification, delivered after it.
            await firstMeHeld;
            return json(200, me(false));
          }
          return json(200, me(true));
        }
        if (url === '/api/auth/verify-email' && init?.method === 'POST') {
          setTimeout(releaseFirstMe, 0);
          return json(200, { status: 'verified' });
        }
        throw new Error(`Unexpected ${url}`);
      }),
    );
    window.history.replaceState(null, '', `/verify-email?token=${TOKEN}`);
    renderRoutes(
      [
        {
          path: '/verify-email',
          element: (
            <>
              <VerifyEmailPage />
              <SessionProbe />
            </>
          ),
        },
      ],
      '/verify-email',
    );
    expect(await screen.findByText(/Your email address is verified/)).toBeInTheDocument();
    expect(await screen.findByText('verified=true')).toBeInTheDocument();
    // Give a late stale response the chance to land; it must not win.
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByText('verified=true')).toBeInTheDocument();
  });
});
