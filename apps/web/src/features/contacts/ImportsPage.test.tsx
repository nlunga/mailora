import { fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderRoutes, routeFetch } from '../../test-utils';
import ImportsPage from './ImportsPage';
import { meAs } from './fixtures.test-helpers';

afterEach(() => vi.unstubAllGlobals());

function open(onUpload: (body: unknown) => { status: number; body?: unknown }) {
  const fetchMock = routeFetch({
    'GET /api/imports/limits': () => ({
      status: 200,
      body: { maxBytes: 1024 * 1024, maxRows: 100000, maxColumns: 100 },
    }),
    'GET /api/imports': () => ({
      status: 200,
      body: {
        items: [
          {
            id: 'i1',
            status: 'completed',
            fileName: 'march.csv',
            totalRows: 10,
            processedRows: 10,
            counts: { created: 8, updated: 1, unchanged: 1, skipped: 0, failed: 0 },
            createdByName: 'Me',
            createdAt: '2026-03-01T10:00:00Z',
            completedAt: '2026-03-01T10:01:00Z',
          },
        ],
        nextCursor: null,
      },
    }),
    'POST /api/imports?fileName=people%20list.csv': onUpload,
  });
  renderRoutes(
    [
      { path: '/app/contacts/imports', element: <ImportsPage /> },
      { path: '/app/contacts/imports/:id', element: <p>Mapping step</p> },
    ],
    '/app/contacts/imports',
    (client) => client.setQueryData(['me'], meAs('owner')),
  );
  return fetchMock;
}

const fileInput = () => document.querySelector<HTMLInputElement>('input[type="file"]')!;

describe('ImportsPage', () => {
  it('lists recent imports and shows the limits', async () => {
    open(() => ({ status: 500 }));
    expect(await screen.findByText('march.csv')).toBeInTheDocument();
    expect(screen.getByText(/8 added, 1 updated/)).toBeInTheDocument();
    expect(await screen.findByText(/Up to 1 MB and 100,000 rows per file/)).toBeInTheDocument();
  });

  it('uploads the file itself as text/csv and opens the mapping step', async () => {
    let body: unknown;
    const fetchMock = open((b) => {
      body = b;
      return { status: 201, body: { id: 'new-import' } };
    });
    await screen.findByText(/Up to 1 MB/);
    const file = new File(['email\na@example.com\n'], 'people list.csv', { type: 'text/csv' });
    fireEvent.change(fileInput(), { target: { files: [file] } });
    expect(await screen.findByText('Mapping step')).toBeInTheDocument();
    expect(body).toBe(file);
    const [, init] = fetchMock.mock.calls.find(([, i]) => i?.method === 'POST')!;
    expect(init?.headers).toEqual({ 'Content-Type': 'text/csv' });
  });

  it('refuses files that are not CSV or too large before uploading', async () => {
    const upload = vi.fn(() => ({ status: 201, body: { id: 'x' } }));
    open(upload);
    await screen.findByText(/Up to 1 MB/);
    fireEvent.change(fileInput(), { target: { files: [new File(['x'], 'sheet.xlsx')] } });
    expect(await screen.findByText(/Choose a CSV file/)).toBeInTheDocument();
    const big = new File([new Uint8Array(1024 * 1024 + 1)], 'people list.csv');
    fireEvent.change(fileInput(), { target: { files: [big] } });
    expect(await screen.findByText(/larger than 1 MB/)).toBeInTheDocument();
    expect(upload).not.toHaveBeenCalled();
  });
});
