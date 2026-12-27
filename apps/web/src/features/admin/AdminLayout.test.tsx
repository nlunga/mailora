import { fireEvent, within, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AdminOrganisationDetail,
  AdminPlan,
  AdminSessionState,
  MeResponse,
} from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../test-utils';
import { AdminLayout } from './AdminLayout';
import OrganisationPage from './OrganisationPage';
import PlansPage from './PlansPage';
import SettingsPage from './SettingsPage';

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

function open(path: string, routes: Parameters<typeof routeFetch>[0]) {
  const fetch = routeFetch({
    'GET /api/auth/me': () => ({ status: 200, body: me }),
    ...routes,
  });
  renderRoutes(
    [
      {
        path: '/admin',
        element: <AdminLayout />,
        children: [
          { index: true, element: <p>Admin home</p> },
          { path: 'organisations/:id', element: <OrganisationPage /> },
          { path: 'plans', element: <PlansPage /> },
          { path: 'settings', element: <SettingsPage /> },
        ],
      },
      { path: '/app', element: <p>Customer app</p> },
    ],
    path,
    (client) => client.setQueryData(['me'], me),
  );
  return fetch;
}

const state = (s: Partial<AdminSessionState>) => () => ({
  status: 200,
  body: { isAdmin: true, active: true, expiresAt: null, ...s },
});

afterEach(() => vi.unstubAllGlobals());

describe('admin portal', () => {
  it('looks like any unknown page to someone who is not an administrator', async () => {
    open('/admin', { 'GET /api/admin/session': state({ isAdmin: false, active: false }) });
    expect(await screen.findByText('Page not found')).toBeInTheDocument();
    expect(screen.queryByText('Admin home')).not.toBeInTheDocument();
  });

  it('asks for an authenticator code, then opens the portal', async () => {
    const user = userEvent.setup();
    let sent: unknown;
    open('/admin', {
      'GET /api/admin/session': state({ active: false }),
      'POST /api/admin/session': (body) => {
        sent = body;
        return { status: 200, body: { isAdmin: true, active: true, expiresAt: null } };
      },
    });
    const field = await screen.findByLabelText('Authenticator code');
    const submit = screen.getByRole('button', { name: 'Continue' });
    expect(submit).toBeDisabled();
    await user.type(field, '123 456');
    await user.click(submit);
    expect(await screen.findByText('Admin home')).toBeInTheDocument();
    expect(sent).toEqual({ code: '123 456' });
    expect(screen.getByText(/recorded in the audit log/)).toBeInTheDocument();
  });

  it('shows a wrong code and clears the field', async () => {
    const user = userEvent.setup();
    open('/admin', {
      'GET /api/admin/session': state({ active: false }),
      'POST /api/admin/session': () => ({
        status: 401,
        body: { error: { code: 'INVALID_CODE', message: 'That code is not right.' } },
      }),
    });
    const field = await screen.findByLabelText('Authenticator code');
    await user.type(field, '000000');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText('That code is not right.')).toBeInTheDocument();
    expect(field).toHaveValue('');
  });

  it('asks for a code again when the admin session ends', async () => {
    let active = true;
    open('/admin/plans', {
      'GET /api/admin/session': () => ({
        status: 200,
        body: { isAdmin: true, active, expiresAt: null },
      }),
      'GET /api/admin/plans': () => {
        active = false;
        return {
          status: 401,
          body: { error: { code: 'ADMIN_SESSION_REQUIRED', message: 'Enter a code.' } },
        };
      },
    });
    expect(await screen.findByLabelText('Authenticator code')).toBeInTheDocument();
  });

  it('saves a plan with blank limits as unlimited', async () => {
    const user = userEvent.setup();
    const plan: AdminPlan = {
      key: 'starter',
      name: 'Starter',
      priceMinor: 24900,
      currency: 'ZAR',
      selfServe: true,
      hasProviderPlan: true,
      subscribers: 3,
      limits: {
        imageStorageMb: 1000,
        contacts: 2500,
        monthlyEmails: 25000,
        users: 3,
        audiences: 5,
        automations: 5,
        integrations: 2,
        monthlyApiRequests: 50000,
      },
    };
    let saved: unknown;
    open('/admin/plans', {
      'GET /api/admin/session': state({}),
      'GET /api/admin/plans': () => ({ status: 200, body: { data: [plan] } }),
      'PUT /api/admin/plans/starter': (body) => {
        saved = body;
        return { status: 204 };
      },
    });
    const contacts = await screen.findByLabelText('Contacts');
    await user.clear(contacts);
    const price = screen.getByLabelText(/Price a month/);
    await user.clear(price);
    await user.type(price, '299.00');
    expect(screen.getByText('Existing subscribers keep their price.')).toBeInTheDocument();
    // Saving wants a reason for the audit log.
    expect(screen.getByRole('button', { name: 'Save Starter' })).toBeDisabled();
    await user.type(screen.getByLabelText(/Reason for the change/), 'Price review');
    await user.click(screen.getByRole('button', { name: 'Save Starter' }));
    await waitFor(() =>
      expect(saved).toEqual({
        name: 'Starter',
        priceMinor: 29900,
        selfServe: true,
        limits: { ...plan.limits, contacts: null },
        reason: 'Price review',
      }),
    );
    expect(await screen.findByText(/New limits apply straight away/)).toBeInTheDocument();
  });

  it('turns maintenance mode on with a message', async () => {
    const user = userEvent.setup();
    let saved: unknown;
    open('/admin/settings', {
      'GET /api/admin/session': state({}),
      'GET /api/admin/settings': () => ({
        status: 200,
        body: {
          maintenance: { enabled: false, message: '' },
          announcement: { message: '', tone: 'info' },
          signups: { enabled: true },
        },
      }),
      'PUT /api/admin/settings/maintenance': (body) => {
        saved = body;
        return { status: 204 };
      },
      'GET /api/platform/status': () => ({ status: 200, body: {} }),
    });
    await user.click(await screen.findByLabelText('Maintenance mode is on'));
    const message = screen.getAllByLabelText('Message')[0]!;
    fireEvent.change(message, { target: { value: 'Back at 10:00' } });
    fireEvent.change(screen.getAllByLabelText(/Reason for the change/)[0]!, {
      target: { value: 'Database upgrade' },
    });
    await user.click(screen.getAllByRole('button', { name: 'Save' })[0]!);
    await waitFor(() =>
      expect(saved).toEqual({
        value: { enabled: true, message: 'Back at 10:00' },
        reason: 'Database upgrade',
      }),
    );
  });

  it('says when suspending stopped a Paystack renewal', async () => {
    const user = userEvent.setup();
    const detail: AdminOrganisationDetail = {
      organisation: {
        id: 'o1',
        name: 'Acme',
        slug: 'acme',
        status: 'active',
        createdAt: '2026-01-01T00:00:00Z',
      },
      members: [],
      subscription: null,
      usage: {
        contacts: 0,
        audiences: 0,
        automations: 0,
        campaigns: 0,
        emailsThisMonth: 0,
        apiRequestsThisMonth: 0,
      },
      sendingLast30Days: { sent: 0, bounced: 0, complained: 0 },
      domains: [],
      invoices: [],
    };
    let sent: unknown;
    open('/admin/organisations/o1', {
      'GET /api/admin/session': state({}),
      'GET /api/admin/organisations/o1': () => ({ status: 200, body: detail }),
      'POST /api/admin/organisations/o1/status': (body) => {
        sent = body;
        return { status: 200, body: { billing: 'renewal_stopped' } };
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Suspend' }));
    await user.type(screen.getByLabelText(/Reason/), 'Spam complaints');
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Suspend' }));
    await waitFor(() => expect(sent).toEqual({ status: 'suspended', reason: 'Spam complaints' }));
    expect(await screen.findByText(/will not renew/)).toBeInTheDocument();
  });
});
