import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OrganisationRole } from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../test-utils';
import { meAs } from '../contacts/fixtures.test-helpers';
import DeliverabilityPage from './DeliverabilityPage';
import { DOMAIN_ID, domain, overview } from './fixtures.test-helpers';

afterEach(() => vi.unstubAllGlobals());

function open(role: OrganisationRole, extra: Parameters<typeof routeFetch>[0] = {}) {
  const fetch = routeFetch({
    'GET /api/deliverability': () => ({ status: 200, body: overview() }),
    'GET /api/sending-domains': () => ({ status: 200, body: { domains: [domain()] } }),
    ...extra,
  });
  renderRoutes(
    [
      { path: '/deliverability', element: <DeliverabilityPage /> },
      { path: '/app/deliverability/domains/:id', element: <p>Domain page</p> },
    ],
    '/deliverability',
    (client) => client.setQueryData(['me'], meAs(role)),
  );
  return fetch;
}

describe('DeliverabilityPage', () => {
  it('shows warnings, domains, rates, the daily chart with a table, and automatic pauses', async () => {
    open('owner');
    expect(await screen.findByText(/hard-bounced/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'example.com' })).toHaveAttribute(
      'href',
      `/app/deliverability/domains/${DOMAIN_ID}`,
    );
    expect(screen.getByText('DKIM record not found')).toBeInTheDocument();
    const bounce = screen.getByText('Hard bounce rate').closest('div')!;
    expect(within(bounce).getByText('2.5%')).toBeInTheDocument();
    expect(within(bounce).getByText('High')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /Emails sent per day/ })).toBeInTheDocument();
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('row')).toHaveLength(31);
    expect(within(table).getByText('1,200')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'December news' })).toBeInTheDocument();
    expect(screen.getByText('Still paused')).toBeInTheDocument();
    expect(screen.getByText('The email provider refused this message')).toBeInTheDocument();
  });

  it('sets when soft bounces mark an address bounced (ADR-0030)', async () => {
    const sent: unknown[] = [];
    open('admin', {
      'PATCH /api/deliverability/settings': (body) => {
        sent.push(body);
        return { status: 204 };
      },
    });
    const select = await screen.findByRole('combobox', { name: 'Treat an address as bounced' });
    expect(select).toHaveValue('3');
    const save = screen.getByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();
    fireEvent.change(select, { target: { value: 'off' } });
    fireEvent.click(save);
    await vi.waitFor(() => expect(sent).toEqual([{ softBounceLimit: null }]));
  });

  it('shows the soft-bounce setting read-only to analysts', async () => {
    open('analyst');
    expect(
      await screen.findByRole('combobox', { name: 'Treat an address as bounced' }),
    ).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });

  it('adds a domain and opens it', async () => {
    const fetch = open('admin', {
      'POST /api/sending-domains': () => ({
        status: 201,
        body: domain({ domain: 'news.example.org' }),
      }),
    });
    fireEvent.change(await screen.findByLabelText('Domain'), {
      target: { value: ' news.example.org ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add domain' }));
    expect(await screen.findByText('Domain page')).toBeInTheDocument();
    const call = fetch.mock.calls.find(([, init]) => init?.method === 'POST')!;
    expect(JSON.parse(String(call[1]!.body))).toEqual({ domain: 'news.example.org' });
  });

  it('shows why a domain could not be added', async () => {
    open('owner', {
      'POST /api/sending-domains': () => ({
        status: 409,
        body: {
          error: {
            code: 'DOMAIN_IN_USE',
            message: 'Another Mailora organisation already sends from this domain.',
          },
        },
      }),
    });
    fireEvent.change(await screen.findByLabelText('Domain'), {
      target: { value: 'taken.example' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add domain' }));
    expect(await screen.findByText(/already sends from this domain/)).toBeInTheDocument();
  });

  it('hides adding from members who cannot manage domains', async () => {
    open('campaign_manager');
    expect(await screen.findByRole('link', { name: 'example.com' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add domain' })).not.toBeInTheDocument();
  });
});
