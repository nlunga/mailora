import { fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OrganisationRole } from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../test-utils';
import { meAs } from '../contacts/fixtures.test-helpers';
import DomainPage from './DomainPage';
import { DOMAIN_ID, domain } from './fixtures.test-helpers';

afterEach(() => vi.unstubAllGlobals());

function open(role: OrganisationRole, extra: Parameters<typeof routeFetch>[0] = {}) {
  let checked = false;
  const fetch = routeFetch({
    [`GET /api/sending-domains/${DOMAIN_ID}`]: () => ({
      status: 200,
      body: checked
        ? domain({
            ready: true,
            dkim: { status: 'verified', selector: 'mailora-1a2b3c4d' },
            issues: [],
          })
        : domain(),
    }),
    [`POST /api/sending-domains/${DOMAIN_ID}/check`]: () => {
      checked = true;
      return { status: 200, body: domain({ checking: true }) };
    },
    ...extra,
  });
  renderRoutes(
    [
      { path: '/app/deliverability/domains/:id', element: <DomainPage /> },
      { path: '/app/deliverability', element: <p>Overview page</p> },
    ],
    `/app/deliverability/domains/${DOMAIN_ID}`,
    (client) => client.setQueryData(['me'], meAs(role)),
  );
  return fetch;
}

describe('DomainPage', () => {
  it('shows the DNS records to publish, copyable, with the issues', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    open('owner');
    expect(await screen.findByRole('heading', { name: 'example.com' })).toBeInTheDocument();
    expect(screen.getByText('mailora-1a2b3c4d._domainkey.example.com')).toBeInTheDocument();
    expect(screen.getByText('The DKIM record was not found yet.')).toBeInTheDocument();
    expect(screen.getByText('Needed')).toBeInTheDocument();
    expect(screen.getByText('Recommended')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Copy DKIM record value' }));
    expect(writeText).toHaveBeenCalledWith('v=DKIM1; k=rsa; p=MIIBIjANBg');
    expect(await screen.findByRole('button', { name: 'Copy DKIM record value' })).toHaveTextContent(
      'Copied',
    );
  });

  it('checks again on request and shows the result', async () => {
    open('admin');
    fireEvent.click(await screen.findByRole('button', { name: 'Check now' }));
    expect(await screen.findByText('Verified', { selector: 'span' })).toBeInTheDocument();
  });

  it('removes the domain after confirmation, or explains why it cannot', async () => {
    open('owner', {
      [`DELETE /api/sending-domains/${DOMAIN_ID}`]: () => ({
        status: 409,
        body: {
          error: {
            code: 'DOMAIN_IN_USE_BY_CAMPAIGNS',
            message: 'Campaigns that are scheduled or sending use this domain.',
          },
        },
      }),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove domain?' }));
    expect(await screen.findByText(/scheduled or sending use this domain/)).toBeInTheDocument();
  });

  it('is read-only for members who cannot manage domains', async () => {
    open('read_only');
    expect(await screen.findByRole('heading', { name: 'example.com' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Check now' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();
  });
});
