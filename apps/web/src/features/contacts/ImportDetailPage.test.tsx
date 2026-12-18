import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ImportDetail } from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../test-utils';
import ImportDetailPage from './ImportDetailPage';
import {
  AUDIENCE_ID,
  FIELD_ID,
  TAG_ID,
  audiencesBody,
  meAs,
  tagsBody,
} from './fixtures.test-helpers';

afterEach(() => vi.unstubAllGlobals());

const IMPORT_ID = '44444444-4444-4444-8444-444444444444';

function detail(overrides: Partial<ImportDetail> = {}): ImportDetail {
  return {
    id: IMPORT_ID,
    status: 'uploaded',
    fileName: 'people.csv',
    totalRows: 1200,
    processedRows: 0,
    counts: { created: 0, updated: 0, unchanged: 0, skipped: 0, failed: 0 },
    createdByName: 'Me',
    createdAt: '2026-01-01T00:00:00Z',
    completedAt: null,
    headers: ['E-mail', 'First name', 'Seats', 'Notes'],
    preview: [
      ['ada@example.com', 'Ada', '3', 'x'],
      ['not-an-email', 'Bob', '1', ''],
      ['cy@example.com', 'Cy', 'many', ''],
    ],
    options: null,
    startedAt: null,
    errorMessage: null,
    errorReportAvailable: false,
    ...overrides,
  };
}

function open(
  current: ImportDetail,
  onStart?: (body: unknown) => { status: number; body?: unknown },
) {
  const fetchMock = routeFetch({
    [`GET /api/imports/${IMPORT_ID}`]: () => ({ status: 200, body: current }),
    'GET /api/audiences': () => ({ status: 200, body: audiencesBody }),
    'GET /api/tags': () => ({ status: 200, body: tagsBody }),
    'GET /api/custom-fields': () => ({
      status: 200,
      body: { fields: [{ id: FIELD_ID, key: 'seats', label: 'Seats', type: 'number' }] },
    }),
    [`POST /api/imports/${IMPORT_ID}/start`]:
      onStart ?? (() => ({ status: 200, body: { status: 'queued' } })),
  });
  renderRoutes(
    [{ path: '/app/contacts/imports/:id', element: <ImportDetailPage /> }],
    `/app/contacts/imports/${IMPORT_ID}`,
    (client) => client.setQueryData(['me'], meAs('owner')),
  );
  return fetchMock;
}

describe('ImportDetailPage: mapping', () => {
  it('suggests a mapping and previews rows with the shared validator', async () => {
    open(detail());
    expect(await screen.findByLabelText('Import “E-mail” as')).toHaveValue('email');
    expect(screen.getByLabelText('Import “First name” as')).toHaveValue('firstName');
    expect(screen.getByLabelText('Import “Seats” as')).toHaveValue(`field:${FIELD_ID}`);
    expect(screen.getByLabelText('Import “Notes” as')).toHaveValue('');
    expect(screen.getByText('Email address is not valid')).toBeInTheDocument();
    expect(screen.getByText('Seats: enter a plain number, such as 42 or 3.5')).toBeInTheDocument();
    expect(screen.getAllByText('Ready')).toHaveLength(1);
  });

  it('moves a target when it is chosen for a second column', async () => {
    open(detail());
    fireEvent.change(await screen.findByLabelText('Import “Notes” as'), {
      target: { value: 'email' },
    });
    expect(screen.getByLabelText('Import “Notes” as')).toHaveValue('email');
    expect(screen.getByLabelText('Import “E-mail” as')).toHaveValue('');
  });

  it('requires consent for subscribed imports, then sends the options', async () => {
    let sent: Record<string, unknown> | undefined;
    open(detail(), (body) => {
      sent = body as Record<string, unknown>;
      return { status: 200, body: { status: 'queued' } };
    });
    fireEvent.change(await screen.findByLabelText('Add to audience'), {
      target: { value: AUDIENCE_ID },
    });
    fireEvent.change(screen.getByLabelText('Status for people new to this audience'), {
      target: { value: 'subscribed' },
    });
    fireEvent.click(screen.getByLabelText('VIP'));
    fireEvent.click(screen.getByRole('button', { name: 'Import 1,200 rows' }));
    expect(
      await screen.findByText('Confirm you have permission to email these people'),
    ).toBeInTheDocument();
    expect(sent).toBeUndefined();

    fireEvent.click(screen.getByLabelText(/everyone in this file agreed/));
    fireEvent.click(screen.getByRole('button', { name: 'Import 1,200 rows' }));
    await vi.waitFor(() => expect(sent).toBeDefined());
    expect(sent).toEqual({
      columns: ['email', 'firstName', `field:${FIELD_ID}`, null],
      audienceId: AUDIENCE_ID,
      status: 'subscribed',
      consentAttested: true,
      tagIds: [TAG_ID],
      updateExisting: false,
    });
  });

  it('asks for an email column before starting', async () => {
    const fetchMock = open(detail());
    fireEvent.change(await screen.findByLabelText('Import “E-mail” as'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Import 1,200 rows' }));
    expect(await screen.findByText('Choose the email column')).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });
});

describe('ImportDetailPage: progress and results', () => {
  it('shows progress while running', async () => {
    open(
      detail({
        status: 'processing',
        processedRows: 300,
        counts: { created: 290, updated: 0, unchanged: 0, skipped: 4, failed: 6 },
      }),
    );
    const bar = await screen.findByRole('progressbar', { name: 'Import progress' });
    expect(bar).toHaveAttribute('aria-valuenow', '25');
    expect(screen.getByRole('button', { name: 'Stop import' })).toBeInTheDocument();
  });

  it('summarises a finished import and offers the problem report', async () => {
    open(
      detail({
        status: 'completed',
        processedRows: 1200,
        counts: { created: 1100, updated: 50, unchanged: 40, skipped: 4, failed: 6 },
        errorReportAvailable: true,
      }),
    );
    const added = (await screen.findByText('Added')).parentElement!;
    expect(within(added).getByText('1,100')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Download 10 problem rows' })).toHaveAttribute(
      'href',
      `/api/imports/${IMPORT_ID}/errors.csv`,
    );
    expect(screen.queryByRole('button', { name: 'Stop import' })).not.toBeInTheDocument();
  });
});
