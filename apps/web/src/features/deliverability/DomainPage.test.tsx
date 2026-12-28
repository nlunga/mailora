import { fireEvent, screen, within } from '@testing-library/react';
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

  it('sets up a tracking domain once DKIM is verified (ADR-0037)', async () => {
    const url = `/api/sending-domains/${DOMAIN_ID}`;
    const verified = { ready: true, dkim: { status: 'verified' as const, selector: 's' } };
    let tracking: { host: string; status: 'not_found' } | null = null;
    const fetch = open('owner', {
      [`GET ${url}`]: () => ({ status: 200, body: domain({ ...verified, tracking }) }),
      [`PUT ${url}/tracking-host`]: () => {
        tracking = { host: 'click.example.com', status: 'not_found' };
        return { status: 200, body: domain({ ...verified, tracking }) };
      },
    });
    expect(await screen.findByLabelText('Name')).toHaveValue('click');
    fireEvent.click(screen.getByRole('button', { name: 'Set up' }));
    expect(await screen.findByText('Waiting for DNS')).toBeInTheDocument();
    expect(screen.getByText('click.example.com')).toBeInTheDocument();
    expect(fetch).toHaveBeenCalled();
  });

  it('shows the MAIL FROM records with SES (ADR-0032)', async () => {
    const mx = {
      purpose: 'mail_from_mx' as const,
      type: 'MX' as const,
      name: 'bounce.example.com',
      value: 'feedback-smtp.eu-west-1.amazonses.com',
      priority: 10,
      required: false,
      done: true,
    };
    const spf = {
      ...mx,
      purpose: 'mail_from_spf' as const,
      type: 'TXT' as const,
      priority: undefined,
      done: false,
      value: 'v=spf1 include:amazonses.com ~all',
    };
    open('owner', {
      [`GET /api/sending-domains/${DOMAIN_ID}`]: () => ({
        status: 200,
        body: domain({
          mailFrom: { domain: 'bounce.example.com', status: 'verified', spfPublished: false },
          records: [...domain().records, mx, spf],
        }),
      }),
    });
    expect(await screen.findByRole('heading', { name: 'MAIL FROM (MX)' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'MAIL FROM (SPF)' })).toBeInTheDocument();
    expect(
      screen.getByText('Add each record with the type shown.', { exact: false }),
    ).toBeInTheDocument();
    expect(screen.getByText('MX')).toBeInTheDocument();
    expect(screen.getByText('Priority')).toBeInTheDocument();
    expect(screen.getByText('10')).toBeInTheDocument();
    // The host alone is copied, without the priority.
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    fireEvent.click(screen.getByRole('button', { name: 'Copy MAIL FROM (MX) record value' }));
    expect(writeText).toHaveBeenCalledWith('feedback-smtp.eu-west-1.amazonses.com');
    expect(
      screen.queryByRole('button', { name: 'Copy MAIL FROM (MX) record priority' }),
    ).toBeNull();
    // Published only where it was found: the MX by SES, the TXT not yet.
    const item = (name: string) => within(screen.getByRole('heading', { name }).closest('li')!);
    expect(item('MAIL FROM (MX)').getByText('Published')).toBeInTheDocument();
    expect(item('MAIL FROM (SPF)').getByText('Recommended')).toBeInTheDocument();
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

  it('rotates the DKIM key of a verified domain, shows the new record, and can cancel (ADR-0035)', async () => {
    const verified = {
      ready: true,
      dkim: { status: 'verified' as const, selector: 'mailora-1a2b3c4d' },
      issues: [],
    };
    const next = {
      purpose: 'dkim_next' as const,
      type: 'TXT' as const,
      name: 'mailora-99aa88bb._domainkey.example.com',
      value: 'v=DKIM1; k=rsa; p=MIIBnew',
      required: false,
      done: false,
    };
    const rotating = domain({
      ...verified,
      dkimRotation: {
        selector: 'mailora-99aa88bb',
        status: 'not_found',
        requestedAt: new Date().toISOString(),
      },
      records: [...domain().records, next],
    });
    let state: 'idle' | 'rotating' = 'idle';
    const calls: string[] = [];
    open('owner', {
      [`GET /api/sending-domains/${DOMAIN_ID}`]: () => ({
        status: 200,
        body: state === 'rotating' ? rotating : domain(verified),
      }),
      [`POST /api/sending-domains/${DOMAIN_ID}/dkim-rotation`]: () => {
        calls.push('start');
        state = 'rotating';
        return { status: 201, body: rotating };
      },
      [`DELETE /api/sending-domains/${DOMAIN_ID}/dkim-rotation`]: () => {
        calls.push('cancel');
        state = 'idle';
        return { status: 200, body: domain(verified) };
      },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Rotate DKIM key' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create a new key?' }));
    expect(await screen.findByRole('heading', { name: 'New DKIM key' })).toBeInTheDocument();
    expect(screen.getByText('mailora-99aa88bb._domainkey.example.com')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Copy New DKIM key record value' }),
    ).toBeInTheDocument();
    expect(calls).toEqual(['start']);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel rotation' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the new key?' }));
    expect(await screen.findByRole('button', { name: 'Rotate DKIM key' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'New DKIM key' })).toBeNull();
    expect(calls).toEqual(['start', 'cancel']);
  });

  it('no longer offers cancelling once the new record is found', async () => {
    open('owner', {
      [`GET /api/sending-domains/${DOMAIN_ID}`]: () => ({
        status: 200,
        body: domain({
          ready: true,
          dkim: { status: 'verified', selector: 'mailora-1a2b3c4d' },
          dkimRotation: {
            selector: 'mailora-99aa88bb',
            status: 'verified',
            requestedAt: new Date().toISOString(),
          },
          issues: [],
        }),
      }),
    });
    expect(await screen.findByRole('heading', { name: 'DKIM key' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel rotation' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Rotate DKIM key' })).toBeNull();
  });

  it('offers rotation only once the domain is verified, and only to managers', async () => {
    open('owner');
    expect(await screen.findByRole('heading', { name: 'example.com' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Rotate DKIM key' })).toBeNull();
  });

  it('is read-only for members who cannot manage domains', async () => {
    open('read_only', {
      [`GET /api/sending-domains/${DOMAIN_ID}`]: () => ({
        status: 200,
        body: domain({
          ready: true,
          dkim: { status: 'verified', selector: 'mailora-1a2b3c4d' },
          issues: [],
        }),
      }),
    });
    expect(await screen.findByRole('heading', { name: 'example.com' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Check now' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Rotate DKIM key' })).toBeNull();
  });
});
