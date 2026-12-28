import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PlanSummary } from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../test-utils';
import { meAs } from '../contacts/fixtures.test-helpers';
import HomePage from './HomePage';

afterEach(() => vi.unstubAllGlobals());

const limits: PlanSummary['limits'] = {
  contacts: 750,
  monthlyEmails: 3000,
  users: 1,
  audiences: 1,
  automations: 1,
  integrations: 0,
  monthlyApiRequests: 0,
  imageStorageMb: 100,
};
const plans: PlanSummary[] = [
  { key: 'free', name: 'Free', priceMinor: 0, currency: 'ZAR', selfServe: true, limits },
  {
    key: 'business',
    name: 'Business',
    priceMinor: 179950,
    currency: 'ZAR',
    selfServe: true,
    limits: { ...limits, users: 25, automations: null, integrations: 35 },
  },
];

function open({ signedIn = false, signups = true, plansFail = false } = {}) {
  routeFetch({
    'GET /api/auth/me': () =>
      signedIn
        ? { status: 200, body: meAs('owner') }
        : { status: 401, body: { error: { code: 'UNAUTHENTICATED', message: 'Sign in' } } },
    'GET /api/platform/status': () => ({
      status: 200,
      body: { maintenance: { enabled: false }, announcement: null, signupsEnabled: signups },
    }),
    'GET /api/plans': () =>
      plansFail
        ? { status: 400, body: { error: { code: 'BAD', message: 'No' } } }
        : { status: 200, body: { plans, vatIncluded: true } },
  });
  renderRoutes([{ path: '/', element: <HomePage /> }], '/');
}

describe('HomePage', () => {
  it('shows the plans on sale with their own prices and limits', async () => {
    open();
    expect(
      await screen.findByText('Free for 750 contacts and 3,000 emails a month. No card needed.'),
    ).toBeInTheDocument();
    const business = screen.getByRole('heading', { name: 'Business' }).closest('li')!;
    expect(business).toHaveTextContent(/R\s?1\s?799[,.]50\s*a month/);
    expect(within(business).getByText('Unlimited automations')).toBeInTheDocument();
    expect(screen.getByText('1 user')).toBeInTheDocument();
    expect(screen.getByText(/include VAT/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Start with Business' })).toHaveAttribute(
      'href',
      '/register',
    );
    expect(document.title).toBe('Mailora: email marketing for small teams');
  });

  it('leads someone signed in to the app', async () => {
    open({ signedIn: true });
    const links = await screen.findAllByRole('link', { name: 'Open Mailora' });
    for (const link of links) expect(link).toHaveAttribute('href', '/app');
    expect(screen.queryByRole('link', { name: 'Start free' })).not.toBeInTheDocument();
  });

  it('does not offer an account while sign-ups are closed', async () => {
    open({ signups: false });
    expect(await screen.findByText('New accounts are closed for the moment.')).toBeInTheDocument();
    await screen.findByRole('heading', { name: 'Business' });
    for (const link of screen.getAllByRole('link')) {
      expect(link).not.toHaveAttribute('href', '/register');
    }
  });

  it('still works when the plans cannot be loaded', async () => {
    open({ plansFail: true });
    expect(await screen.findByText(/plans could not be loaded/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Start free' })[0]).toHaveAttribute(
      'href',
      '/register',
    );
  });
});
