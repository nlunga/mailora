import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExportSummary } from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../test-utils';
import { meAs } from '../contacts/fixtures.test-helpers';
import ExportsPage from './ExportsPage';

afterEach(() => vi.unstubAllGlobals());

const item = (over: Partial<ExportSummary> = {}): ExportSummary => ({
  id: 'e1',
  kind: 'contacts',
  label: 'Contacts',
  description: 'Contacts: Newsletter',
  status: 'ready',
  fileName: 'contacts-2026-12-27.csv',
  rows: 1200,
  bytes: 48_000,
  error: null,
  createdAt: '2026-12-27T10:00:00Z',
  finishedAt: '2026-12-27T10:01:00Z',
  expiresAt: '2027-01-03T10:01:00Z',
  ...over,
});

describe('exports page', () => {
  it('lists exports with their state, downloads ready ones and removes after confirming', async () => {
    const fetch = routeFetch({
      'GET /api/exports': () => ({
        status: 200,
        body: {
          items: [
            item(),
            item({ id: 'e2', status: 'running', rows: null, bytes: null, expiresAt: null }),
            item({ id: 'e4', rows: 1, bytes: 300, description: 'One person' }),
            item({
              id: 'e3',
              kind: 'audit',
              label: 'Audit log',
              description: 'The whole audit log',
              status: 'failed',
              error: 'You do not have permission to do that.',
              expiresAt: null,
            }),
          ],
        },
      }),
      'DELETE /api/exports/e1': () => ({
        status: 404,
        body: { error: { code: 'NOT_FOUND', message: 'Export not found.' } },
      }),
    });
    renderRoutes([{ path: '/', element: <ExportsPage /> }], '/', (c) =>
      c.setQueryData(['me'], meAs('owner')),
    );
    const list = await screen.findByRole('list', { name: 'Your exports' });
    const rows = within(list).getAllByRole('listitem');
    expect(within(rows[0]!).getByText('Ready')).toBeInTheDocument();
    expect(within(rows[0]!).getByText(/1,200 rows, 46\.9 KB/)).toBeInTheDocument();
    const link = within(rows[0]!).getByRole('link', { name: /Download/ });
    expect(link).toHaveAttribute('href', '/api/exports/e1/download');
    expect(link).toHaveAttribute('download', 'contacts-2026-12-27.csv');
    expect(within(rows[1]!).getByText('Being built')).toBeInTheDocument();
    expect(within(rows[1]!).queryByRole('link', { name: /Download/ })).toBeNull();
    expect(
      within(rows[3]!).getByText('You do not have permission to do that.'),
    ).toBeInTheDocument();
    expect(within(rows[2]!).getByText(/1 row, 300 B/)).toBeInTheDocument();

    const remove = within(rows[0]!).getByRole('button', { name: /Remove Contacts/ });
    fireEvent.click(remove);
    expect(fetch).not.toHaveBeenCalledWith('/api/exports/e1', expect.anything());
    fireEvent.click(remove);
    await vi.waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        '/api/exports/e1',
        expect.objectContaining({ method: 'DELETE' }),
      ),
    );
    // A removal that fails says so.
    expect(await screen.findByRole('alert')).toHaveTextContent('Not removed: Export not found.');
  });

  it('says how to ask for one when there are none', async () => {
    routeFetch({ 'GET /api/exports': () => ({ status: 200, body: { items: [] } }) });
    renderRoutes([{ path: '/', element: <ExportsPage /> }], '/', (c) =>
      c.setQueryData(['me'], meAs('analyst')),
    );
    expect(await screen.findByText(/No exports yet/)).toBeInTheDocument();
  });
});
