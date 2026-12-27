import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ContactDetail, OrganisationRole } from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../test-utils';
import ContactDetailPage from './ContactDetailPage';
import { AUDIENCE_ID, audiencesBody, meAs, tagsBody } from './fixtures.test-helpers';

afterEach(() => vi.unstubAllGlobals());

const ID = 'c0000000-0000-4000-8000-000000000001';
const detail: ContactDetail = {
  id: ID,
  email: 'ada@example.com',
  firstName: 'Ada',
  lastName: 'Lovelace',
  emailStatus: 'active',
  emailStatusChangedAt: null,
  softBounces: 0,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-02T00:00:00Z',
  attributes: {},
  tags: [],
  subscriptions: [
    {
      audienceId: AUDIENCE_ID,
      audienceName: 'Newsletter',
      status: 'unsubscribed',
      state: 'unsubscribed',
      source: 'manual',
      statusChangedAt: '2026-01-02T00:00:00Z',
      subscribedAt: '2026-01-01T00:00:00Z',
      unsubscribedAt: '2026-01-02T00:00:00Z',
    },
  ],
  events: [
    {
      id: 3,
      kind: 'unsubscribed',
      audienceName: 'Newsletter',
      source: 'manual',
      actorName: 'Me',
      metadata: { from: 'subscribed' },
      createdAt: '2026-01-02T00:00:00Z',
    },
    {
      id: 2,
      kind: 'subscribed',
      audienceName: 'Newsletter',
      source: 'manual',
      actorName: 'Me',
      metadata: { consent: 'attested_by_team_member' },
      createdAt: '2026-01-01T00:00:00Z',
    },
    {
      id: 1,
      kind: 'updated',
      audienceName: null,
      source: 'manual',
      actorName: 'Me',
      metadata: { fields: ['firstName', 'attributes'] },
      createdAt: '2026-01-01T00:00:00Z',
    },
  ],
  eventsNext: null,
};

function open(
  role: OrganisationRole,
  onPut?: (body: unknown) => { status: number },
  body: ContactDetail = detail,
  extra: Parameters<typeof routeFetch>[0] = {},
) {
  routeFetch({
    ...extra,
    [`GET /api/contacts/${ID}`]: () => ({ status: 200, body }),
    'GET /api/custom-fields': () => ({ status: 200, body: { fields: [] } }),
    'GET /api/audiences': () => ({ status: 200, body: audiencesBody }),
    'GET /api/tags': () => ({ status: 200, body: tagsBody }),
    ...(onPut ? { [`PUT /api/contacts/${ID}/subscriptions/${AUDIENCE_ID}`]: onPut } : {}),
  });
  renderRoutes(
    [{ path: '/contacts/:id', element: <ContactDetailPage /> }],
    `/contacts/${ID}`,
    (client) => client.setQueryData(['me'], meAs(role)),
  );
}

describe('ContactDetailPage', () => {
  it('offers re-confirmation, never re-subscribing, for someone who unsubscribed', async () => {
    let sent: unknown;
    open('owner', (body) => {
      sent = body;
      return { status: 200 };
    });
    const item = (await screen.findByText('Newsletter', { selector: 'li p' })).closest('li')!;
    expect(within(item).queryByRole('button', { name: /^Subscribe/ })).not.toBeInTheDocument();
    // The unsubscribe record is kept, so removal is not offered.
    expect(within(item).queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();
    fireEvent.click(within(item).getByRole('button', { name: 'Ask to re-confirm' }));
    await vi.waitFor(() => expect(sent).toEqual({ status: 'pending', consentAttested: false }));
  });

  it('says when the last emails bounced temporarily (ADR-0030)', async () => {
    open('owner', undefined, { ...detail, softBounces: 2 });
    expect(
      await screen.findByText(/The last 2 emails to this address bounced temporarily/),
    ).toBeInTheDocument();
  });

  it('says 100 or more at the cap', async () => {
    open('owner', undefined, { ...detail, softBounces: 100 });
    expect(await screen.findByText(/The last 100 or more emails/)).toBeInTheDocument();
  });

  it('says when the soft-bounce limit marked the address bounced (AUD-521)', async () => {
    open('owner', undefined, {
      ...detail,
      emailStatus: 'bounced',
      events: [
        {
          id: 9,
          kind: 'bounced',
          source: 'system',
          audienceName: null,
          actorName: null,
          metadata: { softBounces: 3, limit: 3 },
          createdAt: '2026-01-02T00:00:00Z',
        },
        ...detail.events,
      ],
    });
    expect(
      await screen.findByText('Marked bounced after 3 temporary bounces in a row'),
    ).toBeInTheDocument();
  });

  it('describes history in plain words, including consent', async () => {
    open('owner');
    expect(await screen.findByText('Unsubscribed from Newsletter')).toBeInTheDocument();
    expect(screen.getByText('Subscribed to Newsletter')).toBeInTheDocument();
    expect(screen.getByText(/consent confirmed by team member/)).toBeInTheDocument();
    expect(screen.getByText('Updated first name, custom fields')).toBeInTheDocument();
  });

  it('loads earlier history a page at a time (AUD-055)', async () => {
    const older = { ...detail.events[2]!, id: 0, kind: 'created' as const, metadata: {} };
    open(
      'owner',
      undefined,
      { ...detail, eventsNext: 1 },
      {
        [`GET /api/contacts/${ID}/events?before=1`]: () => ({
          status: 200,
          body: { events: [older], next: null },
        }),
      },
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Show earlier history' }));
    expect(await screen.findByText('Contact created')).toBeInTheDocument();
    // That was the last page.
    expect(screen.queryByRole('button', { name: 'Show earlier history' })).not.toBeInTheDocument();
  });

  it('offers no earlier history when there is none', async () => {
    open('owner');
    await screen.findByText('Unsubscribed from Newsletter');
    expect(screen.queryByRole('button', { name: 'Show earlier history' })).not.toBeInTheDocument();
  });

  it('is read-only for roles without contacts:write', async () => {
    open('analyst');
    expect(await screen.findByLabelText('Email')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete contact' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ask to re-confirm' })).not.toBeInTheDocument();
  });
});
