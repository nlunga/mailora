import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { starterDocument, type DesignDetail, type OrganisationRole } from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../../test-utils';
import { meAs } from '../../contacts/fixtures.test-helpers';
import BuilderPage from './BuilderPage';

afterEach(() => vi.unstubAllGlobals());

const ID = '11111111-1111-4111-8111-111111111111';
const CAMPAIGN = '22222222-2222-4222-8222-222222222222';
const now = new Date().toISOString();

const design = (over: Partial<DesignDetail> = {}): DesignDetail => ({
  id: ID,
  kind: 'design',
  category: null,
  description: '',
  name: 'Spring newsletter',
  revision: 1,
  rowCount: 2,
  updatedAt: now,
  updatedBy: null,
  document: starterDocument(),
  createdAt: now,
  campaign: null,
  ...over,
});

const campaignEmail = design({
  kind: 'campaign',
  campaign: {
    id: CAMPAIGN,
    name: 'Launch',
    status: 'draft',
    editable: true,
    automationId: null,
    kind: 'regular',
    dataFields: [],
  },
});

function open(role: OrganisationRole, detail: DesignDetail, saveStatus = 200) {
  const sent: Array<{ key: string; body: unknown }> = [];
  const record = (key: string, status: number, body: unknown) => (input: unknown) => {
    sent.push({ key, body: input });
    return { status, body };
  };
  const tested = { sent: 1, remaining: 29 };
  routeFetch({
    [`GET /api/designs/${ID}`]: () => ({ status: 200, body: detail }),
    [`PUT /api/designs/${ID}`]: record(
      'save',
      saveStatus,
      saveStatus === 200
        ? { revision: 2, updatedAt: now }
        : { error: { code: 'REVISION_CONFLICT', message: 'Changed somewhere else.' } },
    ),
    [`POST /api/designs/${ID}/test`]: record('design test', 202, tested),
    [`POST /api/campaigns/${CAMPAIGN}/test`]: record('campaign test', 202, tested),
    'GET /api/custom-fields': () => ({ status: 200, body: { customFields: [] } }),
    'GET /api/brand-kits': () => ({ status: 200, body: { brandKits: [] } }),
    'GET /api/sections': () => ({ status: 200, body: { sections: [] } }),
    'POST /api/email/preview': () => ({ status: 500 }),
    'GET /api/organisation/members': () => ({
      status: 200,
      body: {
        members: [
          { userId: 'u1', name: 'Me', email: 'me@example.com', role, joinedAt: now },
          { userId: 'u2', name: 'Ada', email: 'ada@example.com', role: 'owner', joinedAt: now },
        ],
        nextCursor: null,
      },
    }),
  });
  renderRoutes([{ path: '/designs/:id', element: <BuilderPage /> }], `/designs/${ID}`, (client) =>
    client.setQueryData(['me'], meAs(role)),
  );
  return sent;
}

async function openDialog() {
  fireEvent.click(await screen.findByRole('button', { name: 'Send test' }));
  await screen.findByRole('checkbox', { name: 'Me (me@example.com)' });
  // The dialog's own button comes after the toolbar's.
  return screen.getAllByRole('button', { name: 'Send test' }).at(-1)!;
}

const rename = () =>
  fireEvent.change(screen.getByLabelText('Design name'), { target: { value: 'Summer' } });

describe('sending a test from the builder', () => {
  it('saves the latest changes, then sends to the chosen members', async () => {
    const sent = open('designer', design());
    const button = await openDialog();
    rename();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ada (ada@example.com)' }));
    fireEvent.click(button);
    expect(await screen.findByText(/29 more tests can be sent this hour/)).toBeInTheDocument();
    expect(sent).toEqual([
      { key: 'save', body: { revision: 1, name: 'Summer' } },
      { key: 'design test', body: { userIds: ['u1', 'u2'] } },
    ]);
  });

  it('sends nothing when the changes cannot be saved', async () => {
    const sent = open('designer', design(), 409);
    const button = await openDialog();
    rename();
    fireEvent.click(button);
    expect(await screen.findByText('This design cannot be saved right now.')).toBeInTheDocument();
    expect(sent.map((s) => s.key)).toEqual(['save']);
  });

  it("tests a campaign's email through its campaign", async () => {
    const sent = open('campaign_manager', campaignEmail);
    fireEvent.click(await openDialog());
    await waitFor(() =>
      expect(sent).toEqual([{ key: 'campaign test', body: { userIds: ['u1'] } }]),
    );
  });

  it('still shows a send in progress after closing and reopening the dialog', async () => {
    const sent = open('designer', design());
    const real = globalThis.fetch;
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (String(input).endsWith('/test')) await held;
      return real(input, init);
    });
    fireEvent.click(await openDialog());
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    const again = await openDialog();
    expect(again).toBeDisabled();
    fireEvent.click(again);
    release();
    expect(await screen.findByText(/29 more tests can be sent this hour/)).toBeInTheDocument();
    expect(sent).toHaveLength(1);
  });

  it('is in the menu, alone, for an email that is locked', async () => {
    open(
      'campaign_manager',
      design({
        kind: 'campaign',
        campaign: { ...campaignEmail.campaign!, status: 'scheduled', editable: false },
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'More actions' }));
    expect(screen.getAllByRole('menuitem')).toHaveLength(1);
    fireEvent.click(screen.getByRole('menuitem', { name: /Send test/ }));
    expect(await screen.findByRole('dialog', { name: 'Send a test' })).toBeInTheDocument();
  });

  it('is not offered to members who could not send it', async () => {
    open('designer', campaignEmail);
    await screen.findByText('View only');
    expect(screen.queryByRole('button', { name: 'Send test' })).not.toBeInTheDocument();
  });
});
