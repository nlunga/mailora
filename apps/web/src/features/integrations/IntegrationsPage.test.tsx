import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  permissionsFor,
  type ApiKeySummary,
  type MeResponse,
  type OrganisationRole,
  type WebhookEndpointSummary,
} from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../test-utils';
import IntegrationsPage from './IntegrationsPage';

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

const key: ApiKeySummary = {
  id: 'k1',
  name: 'Online shop',
  prefix: 'Ab12Cd34',
  scopes: ['contacts:write', 'events:write'],
  createdByName: 'Me',
  createdAt: '2026-12-01T00:00:00Z',
  lastUsedAt: null,
  expiresAt: null,
  revokedAt: null,
};

const hook: WebhookEndpointSummary = {
  id: 'w1',
  url: 'https://hooks.example.com/mailora',
  description: 'CRM',
  events: ['contact.created'],
  status: 'disabled',
  disabledReason: 'It failed 50 times in a row.',
  consecutiveFailures: 50,
  lastSuccessAt: null,
  createdAt: '2026-12-01T00:00:00Z',
  recent: { succeeded: 3, failed: 1, pending: 0, capped: false },
};

function open(role: OrganisationRole, extra: Parameters<typeof routeFetch>[0] = {}) {
  const fetch = routeFetch({
    'GET /api/auth/me': () => ({ status: 200, body: meAs(role) }),
    'GET /api/integrations/api-keys': () => ({ status: 200, body: [key] }),
    'GET /api/integrations/webhooks': () => ({ status: 200, body: [hook] }),
    'GET /api/integrations/api-logs?limit=50': () => ({
      status: 200,
      body: {
        items: [
          {
            id: 1,
            keyName: 'Online shop',
            keyPrefix: 'Ab12Cd34',
            method: 'POST',
            route: '/api/v1/contacts',
            status: 409,
            errorCode: 'conflict',
            durationMs: 12,
            ipAddress: null,
            occurredAt: new Date().toISOString(),
          },
        ],
        nextCursor: null,
      },
    }),
    ...extra,
  });
  renderRoutes([{ path: '/i', element: <IntegrationsPage /> }], '/i', (client) =>
    client.setQueryData(['me'], meAs(role)),
  );
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

describe('IntegrationsPage', () => {
  it('lists keys, webhooks and requests', async () => {
    open('admin');
    expect(
      await screen.findByText('Online shop', { selector: 'span.font-medium' }),
    ).toBeInTheDocument();
    expect(screen.getByText('mlr_Ab12Cd34_…')).toBeInTheDocument();
    expect(screen.getByText('https://hooks.example.com/mailora')).toBeInTheDocument();
    expect(screen.getByText('Off')).toBeInTheDocument();
    expect(await screen.findByText('POST /api/v1/contacts')).toBeInTheDocument();
    expect(screen.getByText('409')).toBeInTheDocument();
  });

  it('shows a new key once, with its scopes sent as chosen', async () => {
    const fetch = open('admin', {
      'POST /api/integrations/api-keys': (body) => ({
        status: 201,
        body: {
          ...key,
          id: 'k2',
          name: (body as { name: string }).name,
          key: 'mlr_Zz99Yy88_abcdefghijklmnopqrstuvwxyz012345',
        },
      }),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'New API key' }));
    const dialog = await screen.findByRole('dialog', { name: 'New API key' });
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Zapier' } });
    fireEvent.click(within(dialog).getByLabelText(/Create, change and delete contacts/i));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create key' }));
    const secret = await screen.findByRole('dialog', { name: 'Copy your API key' });
    expect(
      within(secret).getByText('mlr_Zz99Yy88_abcdefghijklmnopqrstuvwxyz012345'),
    ).toBeInTheDocument();
    const sent = fetch.mock.calls.find(([, init]) => init?.method === 'POST')!;
    expect(JSON.parse(String(sent[1]!.body))).toMatchObject({
      name: 'Zapier',
      scopes: ['contacts:read', 'contacts:write'],
      expiresInDays: null,
    });
    fireEvent.click(within(secret).getByRole('button', { name: 'I have copied it' }));
    expect(screen.queryByText(/abcdefghijklmnop/)).not.toBeInTheDocument();
  });

  it('lets analysts look but not change anything', async () => {
    open('analyst');
    expect(
      await screen.findByText('Online shop', { selector: 'span.font-medium' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New API key' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New webhook' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Revoke/ })).not.toBeInTheDocument();
  });

  it('checks webhook addresses before sending them', async () => {
    open('admin');
    fireEvent.click(await screen.findByRole('button', { name: 'New webhook' }));
    const dialog = await screen.findByRole('dialog', { name: 'New webhook' });
    fireEvent.change(within(dialog).getByLabelText('Address'), {
      target: { value: 'http://hooks.example.com' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add webhook' }));
    expect(await within(dialog).findByText(/https/i, { selector: 'p' })).toBeInTheDocument();
  });
});
