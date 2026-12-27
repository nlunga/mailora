import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OrganisationRole } from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../test-utils';
import ContactsPage from './ContactsPage';
import {
  AUDIENCE_ID,
  audiencesBody,
  contactSummary,
  meAs,
  SEGMENT_ID,
  segmentsBody,
  tagsBody,
} from './fixtures.test-helpers';

afterEach(() => vi.unstubAllGlobals());

function open(role: OrganisationRole, extra: Parameters<typeof routeFetch>[0] = {}) {
  const fetch = routeFetch({
    'GET /api/audiences': () => ({ status: 200, body: audiencesBody }),
    'GET /api/tags': () => ({ status: 200, body: tagsBody }),
    'GET /api/segments': () => ({ status: 200, body: segmentsBody }),
    'GET /api/contacts': () => ({
      status: 200,
      body: { items: [contactSummary(1), contactSummary(2)], nextCursor: 'CURSOR1' },
    }),
    'GET /api/contacts?cursor=CURSOR1': () => ({
      status: 200,
      body: { items: [contactSummary(3)], nextCursor: null },
    }),
    ...extra,
  });
  const { router } = renderRoutes(
    [{ path: '/contacts', element: <ContactsPage /> }],
    '/contacts',
    (client) => client.setQueryData(['me'], meAs(role)),
  );
  return Object.assign(fetch, { router });
}

describe('ContactsPage', () => {
  it('offers import and export by permission, exporting the current filters', async () => {
    const asked: unknown[] = [];
    const fetch = open('owner', {
      'POST /api/exports': (body) => {
        asked.push(body);
        return { status: 202, body: { id: 'e1', status: 'queued' } };
      },
      [`GET /api/contacts?audienceId=${AUDIENCE_ID}`]: () => ({
        status: 200,
        body: { items: [contactSummary(1)], nextCursor: null },
      }),
    });
    expect(await screen.findByText('Person1')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Import' })).toHaveAttribute(
      'href',
      '/app/contacts/imports',
    );
    await fetch.router.navigate(`/contacts?audienceId=${AUDIENCE_ID}`);
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        `/api/contacts?audienceId=${AUDIENCE_ID}`,
        expect.anything(),
      ),
    );
    await screen.findByText('Person1');
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    // A background export of what the list shows (slice B), announced where it will be.
    expect(await screen.findByText(/Your export is being built/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Exports' })).toHaveAttribute('href', '/app/exports');
    expect(asked).toEqual([{ kind: 'contacts', filters: { audienceId: AUDIENCE_ID } }]);
  });

  it('lets analysts export but not import', async () => {
    open('analyst');
    expect(await screen.findByText('Person1')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Import' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export' })).toBeInTheDocument();
  });

  it('loads further pages with the cursor', async () => {
    open('owner');
    expect(await screen.findByText('Person1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('Person3')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  });

  it('hides selection and adding for read-only roles', async () => {
    open('analyst');
    expect(await screen.findByText('Person1')).toBeInTheDocument();
    expect(screen.queryByLabelText('Select person1@example.com')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Add contact' })).not.toBeInTheDocument();
  });

  it('requires consent before bulk subscribing, and sends the selected ids', async () => {
    let sent: unknown;
    open('owner', {
      'POST /api/contacts/bulk': (body) => {
        sent = body;
        return { status: 200, body: { affected: 1, skipped: 1 } };
      },
    });
    fireEvent.click(await screen.findByLabelText('Select person1@example.com'));
    fireEvent.click(screen.getByLabelText('Select person2@example.com'));
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    const bar = within(screen.getByRole('region', { name: 'Bulk actions' }));
    fireEvent.change(bar.getByLabelText('Action'), { target: { value: 'subscribe' } });
    fireEvent.change(bar.getByLabelText('Audience'), { target: { value: AUDIENCE_ID } });
    const apply = bar.getByRole('button', { name: 'Apply' });
    expect(apply).toBeDisabled();
    fireEvent.click(bar.getByLabelText(/gave permission to receive email/));
    expect(apply).toBeEnabled();
    fireEvent.click(apply);
    expect(await screen.findByText(/1 contact updated, 1 unchanged/)).toBeInTheDocument();
    expect(sent).toEqual({
      action: 'subscribe',
      audienceId: AUDIENCE_ID,
      consentAttested: true,
      contactIds: [contactSummary(1).id, contactSummary(2).id],
    });
  });

  it('sends filters to the API', async () => {
    const fetch = open('owner', {
      'GET /api/contacts?state=pending': () => ({
        status: 200,
        body: { items: [], nextCursor: null },
      }),
    });
    await screen.findByText('Person1');
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'pending' } });
    expect(await screen.findByText('No contacts match these filters')).toBeInTheDocument();
    await waitFor(() =>
      expect(fetch.mock.calls.map((c) => String(c[0]))).toContain('/api/contacts?state=pending'),
    );
  });

  it('asks for consent again when the bulk target audience changes', async () => {
    open('owner', {
      'GET /api/audiences': () => ({
        status: 200,
        body: {
          audiences: [
            ...audiencesBody.audiences,
            {
              ...audiencesBody.audiences[0]!,
              id: '44444444-4444-4444-8444-444444444444',
              name: 'Offers',
            },
          ],
        },
      }),
    });
    fireEvent.click(await screen.findByLabelText('Select person1@example.com'));
    const bar = within(screen.getByRole('region', { name: 'Bulk actions' }));
    fireEvent.change(bar.getByLabelText('Action'), { target: { value: 'subscribe' } });
    fireEvent.change(bar.getByLabelText('Audience'), { target: { value: AUDIENCE_ID } });
    fireEvent.click(bar.getByLabelText(/gave permission to receive email/));
    expect(bar.getByRole('button', { name: 'Apply' })).toBeEnabled();
    fireEvent.change(bar.getByLabelText('Audience'), {
      target: { value: '44444444-4444-4444-8444-444444444444' },
    });
    expect(bar.getByLabelText(/gave permission to receive email/)).not.toBeChecked();
    expect(bar.getByRole('button', { name: 'Apply' })).toBeDisabled();
  });

  it('keeps the search in the address', async () => {
    const fetch = open('owner', {
      'GET /api/contacts?search=ada': () => ({
        status: 200,
        body: { items: [], nextCursor: null },
      }),
    });
    await screen.findByText('Person1');
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: ' ada ' } });
    await waitFor(() => expect(fetch.router.state.location.search).toBe('?search=ada'));
  });

  it('filters by segment and exports the same segment', async () => {
    const asked: unknown[] = [];
    const fetch = open('owner', {
      'POST /api/exports': (body) => {
        asked.push(body);
        return { status: 202, body: { id: 'e1', status: 'queued' } };
      },
      [`GET /api/contacts?segmentId=${SEGMENT_ID}`]: () => ({
        status: 200,
        body: { items: [contactSummary(2)], nextCursor: null },
      }),
    });
    await screen.findByText('person1@example.com');
    const select = screen.getByLabelText('Segment');
    await within(select).findByRole('option', { name: 'Big accounts' });
    fireEvent.change(select, { target: { value: SEGMENT_ID } });
    expect(await screen.findByText('person2@example.com')).toBeInTheDocument();
    expect(screen.queryByText('person1@example.com')).not.toBeInTheDocument();
    expect(fetch.router.state.location.search).toBe(`?segmentId=${SEGMENT_ID}`);
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    await screen.findByText(/Your export is being built/);
    expect(asked).toEqual([{ kind: 'contacts', filters: { segmentId: SEGMENT_ID } }]);
  });

  it('shows a deleted segment named in the address so it can be cleared', async () => {
    const gone = '66666666-6666-4666-8666-666666666666';
    const fetch = open('owner', {
      [`GET /api/contacts?segmentId=${gone}`]: () => ({
        status: 400,
        body: {
          error: { code: 'VALIDATION_FAILED', message: 'Choose a segment in this organisation.' },
        },
      }),
    });
    await fetch.router.navigate(`/contacts?segmentId=${gone}`);
    expect(await screen.findByText('Choose a segment in this organisation.')).toBeInTheDocument();
    const select = screen.getByLabelText('Segment');
    await within(select).findByRole('option', { name: 'Deleted segment' });
    expect(select).toHaveValue(gone);
    fireEvent.change(select, { target: { value: '' } });
    expect(await screen.findByText('person1@example.com')).toBeInTheDocument();
  });
});
