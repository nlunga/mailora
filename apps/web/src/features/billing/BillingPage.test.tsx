import { fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  permissionsFor,
  type BillingOverview,
  type InvoiceSummary,
  type MeResponse,
  type OrganisationRole,
  type PlanSummary,
} from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../test-utils';
import BillingPage from './BillingPage';

function meAs(role: OrganisationRole): MeResponse {
  return {
    user: {
      id: 'u1',
      name: 'Me',
      email: 'me@example.com',
      emailVerified: true,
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

const limits = (n: number | null) => ({
  contacts: n,
  monthlyEmails: n,
  users: n,
  audiences: n,
  automations: n,
  integrations: n,
  monthlyApiRequests: n,
  imageStorageMb: n,
});
const plan = (key: PlanSummary['key'], name: string, priceMinor: number, n: number | null) => ({
  key,
  name,
  priceMinor,
  currency: 'ZAR',
  selfServe: key !== 'enterprise',
  limits: limits(n),
});
const PLANS: PlanSummary[] = [
  plan('free', 'Free', 0, 1),
  plan('starter', 'Starter', 24900, 10),
  plan('professional', 'Professional', 69900, 100),
  plan('business', 'Business', 179900, 1000),
  plan('enterprise', 'Enterprise', 0, null),
];

function overview(over: Partial<BillingOverview> = {}): BillingOverview {
  return {
    plan: PLANS[0]!,
    subscribedPlanKey: null,
    status: null,
    currentPeriodEnd: null,
    graceUntil: null,
    pendingPlanKey: null,
    provider: null,
    meters: [
      { key: 'contacts', used: 400, limit: 500, share: 0.8, over: false },
      { key: 'monthlyEmails', used: 10, limit: 2500, share: 0.004, over: false },
      { key: 'users', used: 1, limit: 1, share: 1, over: false },
      { key: 'audiences', used: 1, limit: null, share: null, over: false },
    ],
    usageResetsAt: '2027-01-01T00:00:00.000Z',
    plans: PLANS,
    profile: { legalName: null, address: null, vatNumber: null, billingEmail: null },
    vatRate: 0.15,
    ...over,
  };
}

const invoice: InvoiceSummary = {
  id: 'i1',
  number: 'MLR-000001',
  planKey: 'starter',
  planName: 'Starter',
  periodStart: '2026-12-01T00:00:00Z',
  periodEnd: '2027-01-01T00:00:00Z',
  totalMinor: 24900,
  vatMinor: 3248,
  currency: 'ZAR',
  status: 'paid',
  createdAt: '2026-12-01T00:00:00Z',
  paidAt: '2026-12-01T00:00:00Z',
};

function open(
  role: OrganisationRole,
  billing: BillingOverview,
  extra: Parameters<typeof routeFetch>[0] = {},
  path = '/b',
) {
  const fetch = routeFetch({
    'GET /api/billing': () => ({ status: 200, body: billing }),
    'GET /api/billing/invoices': () => ({ status: 200, body: [invoice] }),
    ...extra,
  });
  renderRoutes([{ path: '/b', element: <BillingPage /> }], path, (client) =>
    client.setQueryData(['me'], meAs(role)),
  );
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

describe('BillingPage', () => {
  it('shows the plan, usage and history', async () => {
    open('owner', overview());
    expect(await screen.findByText('400 of 500')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Contacts' })).toHaveAttribute(
      'aria-valuenow',
      '80',
    );
    expect(await screen.findByText('MLR-000001')).toBeInTheDocument();
    expect(screen.getByText(/VAT included/)).toBeInTheDocument();
    expect(screen.getByText('Your current plan')).toBeInTheDocument();
    expect(screen.getByText('Arranged with us. Contact us to discuss.')).toBeInTheDocument();
  });

  it('sends the owner to the payment page for a plan', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    const fetch = open('owner', overview(), {
      'POST /api/billing/checkout': () => ({
        status: 200,
        body: { reference: 'mlr-1', authorizationUrl: 'https://checkout.paystack.com/abc' },
      }),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Starter' }));
    await vi.waitFor(() =>
      expect(assign).toHaveBeenCalledWith('https://checkout.paystack.com/abc'),
    );
    const sent = fetch.mock.calls.find(([, init]) => init?.method === 'POST')!;
    expect(JSON.parse(String(sent[1]!.body))).toEqual({ planKey: 'starter' });
  });

  it('confirms a payment on the way back from the payment page', async () => {
    open(
      'owner',
      overview(),
      {
        'POST /api/billing/checkout/mlr-0123456789abcdef01234567/complete': () => ({
          status: 200,
          body: { status: 'completed', planKey: 'starter' },
        }),
      },
      '/b?reference=mlr-0123456789abcdef01234567',
    );
    expect(await screen.findByText(/Payment received/)).toBeInTheDocument();
  });

  it('warns about a failed payment and a scheduled change', async () => {
    open(
      'owner',
      overview({
        plan: PLANS[2]!,
        subscribedPlanKey: 'professional',
        status: 'past_due',
        provider: 'paystack',
        currentPeriodEnd: '2027-01-10T00:00:00Z',
        graceUntil: '2027-01-07T00:00:00Z',
      }),
    );
    expect(
      await screen.findByText(/last payment for the Professional plan failed/),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Update card' }).length).toBeGreaterThan(0);
  });

  it('offers cheaper plans at period end and lets admins look but not change', async () => {
    open(
      'admin',
      overview({
        plan: PLANS[2]!,
        subscribedPlanKey: 'professional',
        status: 'active',
        provider: 'paystack',
        currentPeriodEnd: '2027-01-10T00:00:00Z',
      }),
    );
    expect(await screen.findByText('400 of 500')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Switch at period end/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel plan' })).not.toBeInTheDocument();
    expect(screen.queryByText('Billing details')).not.toBeInTheDocument();
  });

  it('asks the owner to confirm a downgrade', async () => {
    const fetch = open(
      'owner',
      overview({
        plan: PLANS[2]!,
        subscribedPlanKey: 'professional',
        status: 'active',
        provider: 'paystack',
        currentPeriodEnd: '2027-01-10T00:00:00Z',
      }),
      { 'POST /api/billing/change-plan': () => ({ status: 204 }) },
    );
    const switchButton = (
      await screen.findAllByRole('button', { name: 'Switch at period end' })
    )[0]!;
    fireEvent.click(switchButton);
    fireEvent.click(await screen.findByRole('button', { name: /Switch on/ }));
    await vi.waitFor(() =>
      expect(fetch.mock.calls.some(([url]) => String(url) === '/api/billing/change-plan')).toBe(
        true,
      ),
    );
  });

  it('tells people without billing access whom to ask', async () => {
    open('analyst', overview());
    expect(await screen.findByText(/Ask an owner/)).toBeInTheDocument();
  });
});
