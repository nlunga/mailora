import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CampaignSummary, OrganisationRole } from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../test-utils';
import { meAs } from '../contacts/fixtures.test-helpers';
import CampaignsPage from './CampaignsPage';

afterEach(() => vi.unstubAllGlobals());

const NEW_ID = '99999999-9999-4999-8999-999999999999';
const TEMPLATE_ID = '88888888-8888-4888-8888-888888888888';
const campaign = (over: Partial<CampaignSummary>): CampaignSummary => ({
  id: '77777777-7777-4777-8777-777777777777',
  name: 'March news',
  kind: 'regular',
  status: 'draft',
  subject: 'Hello',
  audience: { id: 'a1', name: 'Newsletter' },
  recipientCount: null,
  scheduledAt: null,
  queuedAt: null,
  completedAt: null,
  archivedAt: null,
  updatedAt: new Date().toISOString(),
  updatedBy: null,
  ...over,
});

function open(role: OrganisationRole, campaigns: CampaignSummary[]) {
  const sent: unknown[] = [];
  const fetch = routeFetch({
    'GET /api/campaigns?archived=false': () => ({ status: 200, body: { campaigns } }),
    'GET /api/designs?kind=template': () => ({
      status: 200,
      body: {
        designs: [
          {
            id: TEMPLATE_ID,
            kind: 'template',
            name: 'Promo',
            category: 'promotion',
            description: '',
            revision: 1,
            rowCount: 2,
            updatedAt: new Date().toISOString(),
            updatedBy: null,
          },
        ],
      },
    }),
    'GET /api/designs?kind=design': () => ({ status: 200, body: { designs: [] } }),
    'GET /api/templates/library': () => ({ status: 200, body: { templates: [] } }),
    'POST /api/campaigns': (body) => {
      sent.push(body);
      return { status: 201, body: { id: NEW_ID } };
    },
    [`GET /api/campaigns/${NEW_ID}`]: () => ({ status: 404, body: {} }),
  });
  renderRoutes(
    [
      { path: '/campaigns', element: <CampaignsPage /> },
      { path: '/app/campaigns/:id', element: <p>Campaign page</p> },
    ],
    '/campaigns',
    (client) => client.setQueryData(['me'], meAs(role)),
  );
  return { fetch, sent };
}

describe('CampaignsPage', () => {
  it('lists campaigns with their status and what happens next', async () => {
    const at = '2027-03-01T09:00:00Z';
    open('campaign_manager', [
      campaign({}),
      campaign({ id: 'c2', name: 'Spring sale', status: 'scheduled', scheduledAt: at }),
      campaign({ id: 'c3', name: 'Launch', status: 'queued', recipientCount: 1200 }),
      campaign({ id: 'c4', name: 'Promo', status: 'sending', recipientCount: 300 }),
      campaign({
        id: 'c5',
        name: 'Winter',
        status: 'completed',
        recipientCount: 50,
        completedAt: '2026-12-01T10:00:00Z',
      }),
    ]);
    const list = await screen.findByRole('list');
    expect(within(list).getAllByRole('listitem')).toHaveLength(5);
    expect(screen.getByText('Scheduled')).toBeInTheDocument();
    expect(screen.getByText(/1,200 recipients, sending shortly/)).toBeInTheDocument();
    expect(screen.getByText(/Sending to 300 recipients/)).toBeInTheDocument();
    expect(screen.getByText(/Sent to 50 recipients/)).toBeInTheDocument();
    // Only drafts, cancelled and failed campaigns can be deleted.
    expect(screen.getByRole('button', { name: 'Delete March news' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete Launch' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Archive Spring sale' })).not.toBeInTheDocument();
  });

  it('creates a campaign from a saved template and opens it', async () => {
    const { sent } = open('campaign_manager', []);
    fireEvent.click(await screen.findByRole('button', { name: 'New campaign' }));
    const dialog = screen.getByRole('dialog', { name: 'New campaign' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Campaign name' }), {
      target: { value: 'April news' },
    });
    const source = within(dialog).getByRole('combobox', { name: 'Start from' });
    await within(dialog).findByRole('option', { name: 'Your template: Promo' });
    fireEvent.change(source, { target: { value: `design:${TEMPLATE_ID}` } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create campaign' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      name: 'April news',
      kind: 'regular',
      source: { type: 'design', id: TEMPLATE_ID },
    });
    expect(await screen.findByText('Campaign page')).toBeInTheDocument();
  });

  it('creates an RSS campaign in the browser’s time zone', async () => {
    const { sent } = open('campaign_manager', []);
    fireEvent.click(await screen.findByRole('button', { name: 'New campaign' }));
    const dialog = screen.getByRole('dialog', { name: 'New campaign' });
    fireEvent.click(within(dialog).getByRole('radio', { name: /RSS campaign/ }));
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Campaign name' }), {
      target: { value: 'Blog digest' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create campaign' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      name: 'Blog digest',
      kind: 'rss',
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
  });

  it('marks RSS campaigns in the list', async () => {
    open('campaign_manager', [campaign({ kind: 'rss', status: 'sending', name: 'Digest' })]);
    expect(await screen.findByText('RSS')).toBeInTheDocument();
    expect(screen.getByText(/Active: sends new posts/)).toBeInTheDocument();
  });

  it('shows campaigns without editing actions to read-only members', async () => {
    open('analyst', [campaign({})]);
    await screen.findByText('March news');
    expect(screen.queryByRole('button', { name: 'New campaign' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Duplicate/ })).not.toBeInTheDocument();
  });
});
