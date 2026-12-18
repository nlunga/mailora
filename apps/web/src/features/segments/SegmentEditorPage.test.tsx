import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OrganisationRole, SegmentDetail } from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../test-utils';
import {
  FIELD_ID,
  SEGMENT_ID,
  TAG_ID,
  audiencesBody,
  contactSummary,
  meAs,
  tagsBody,
} from '../contacts/fixtures.test-helpers';
import SegmentEditorPage from './SegmentEditorPage';

afterEach(() => vi.unstubAllGlobals());

const DELETED_TAG = '55555555-5555-4555-8555-555555555555';

function open(role: OrganisationRole, path: string, extra: Parameters<typeof routeFetch>[0] = {}) {
  const fetch = routeFetch({
    'GET /api/audiences': () => ({ status: 200, body: audiencesBody }),
    'GET /api/tags': () => ({ status: 200, body: tagsBody }),
    'GET /api/custom-fields': () => ({
      status: 200,
      body: { fields: [{ id: FIELD_ID, key: 'seats', label: 'Seats', type: 'number' }] },
    }),
    'POST /api/segments/preview': () => ({
      status: 200,
      body: { count: 3, sample: [contactSummary(1)] },
    }),
    ...extra,
  });
  const { router } = renderRoutes(
    [
      { path: '/app/segments', element: <p>Segment list</p> },
      { path: '/app/segments/new', element: <SegmentEditorPage /> },
      { path: '/app/segments/:id', element: <SegmentEditorPage /> },
    ],
    path,
    (client) => client.setQueryData(['me'], meAs(role)),
  );
  return Object.assign(fetch, { router });
}

const posted = (fetch: ReturnType<typeof open>, url: string) =>
  fetch.mock.calls
    .filter(([u, init]) => String(u) === url && init?.method === 'POST')
    .map(([, init]) => JSON.parse(String(init!.body)));

describe('SegmentEditorPage', () => {
  it('builds a segment with a live preview and saves it', async () => {
    let saved: unknown;
    const fetch = open('owner', '/app/segments/new', {
      'POST /api/segments': (body) => {
        saved = body;
        return { status: 201, body: { id: SEGMENT_ID } };
      },
      [`GET /api/segments/${SEGMENT_ID}`]: () => ({ status: 200, body: savedDetail() }),
    });
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'VIPs' } });
    fireEvent.change(screen.getByLabelText('Group 1, condition 1: what to check'), {
      target: { value: 'tag' },
    });
    fireEvent.change(screen.getByLabelText('Group 1, condition 1: tag'), {
      target: { value: TAG_ID },
    });
    expect(await screen.findByText('3', {}, { timeout: 2000 })).toBeInTheDocument();
    expect(screen.getByText('contacts match')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Person1' })).toBeInTheDocument();
    const expected = {
      match: 'all',
      groups: [{ match: 'all', conditions: [{ kind: 'tag', op: 'has', tagId: TAG_ID }] }],
    };
    expect(posted(fetch, '/api/segments/preview').at(-1)).toEqual({ definition: expected });

    fireEvent.click(screen.getByRole('button', { name: 'Save segment' }));
    await waitFor(() =>
      expect(fetch.router.state.location.pathname).toBe(`/app/segments/${SEGMENT_ID}`),
    );
    expect(saved).toEqual({ name: 'VIPs', description: null, definition: expected });
    expect(await screen.findByText('Segment saved.')).toBeInTheDocument();
  });

  it('explains incomplete conditions instead of saving', async () => {
    const fetch = open('owner', '/app/segments/new');
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Seats' } });
    fireEvent.change(screen.getByLabelText('Group 1, condition 1: what to check'), {
      target: { value: `field:${FIELD_ID}` },
    });
    fireEvent.change(screen.getByLabelText('Group 1, condition 1: comparison'), {
      target: { value: 'gt' },
    });
    fireEvent.change(screen.getByLabelText('Group 1, condition 1: value'), {
      target: { value: '' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add condition' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save segment' }));
    expect(await screen.findByText('Some conditions need attention.')).toBeInTheDocument();
    expect(screen.getAllByText(/enter a/i)).toHaveLength(2);
    expect(screen.getByText('Complete the conditions to see who matches.')).toBeInTheDocument();
    expect(posted(fetch, '/api/segments')).toEqual([]);
    expect(posted(fetch, '/api/segments/preview')).toEqual([]);
  });

  it('shows deleted references on a saved segment and stays read-only without permission', async () => {
    open('read_only', `/app/segments/${SEGMENT_ID}`, {
      [`GET /api/segments/${SEGMENT_ID}`]: () => ({
        status: 200,
        body: savedDetail({ tagId: DELETED_TAG, problemCount: 1 }),
      }),
    });
    expect(await screen.findByText('This tag was deleted')).toBeInTheDocument();
    expect(screen.getByText(/refers to something that was deleted/)).toBeInTheDocument();
    expect(screen.getByLabelText('Group 1, condition 1: tag')).toBeDisabled();
    expect(screen.getByRole('option', { name: 'Deleted tag' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View contacts' })).toHaveAttribute(
      'href',
      `/app/contacts?segmentId=${SEGMENT_ID}`,
    );
  });
});

describe('deleting', () => {
  it('deletes after confirmation and returns to the list', async () => {
    let deleted = false;
    const fetch = open('owner', `/app/segments/${SEGMENT_ID}`, {
      [`GET /api/segments/${SEGMENT_ID}`]: () =>
        deleted
          ? { status: 404, body: { error: { code: 'NOT_FOUND', message: 'Segment not found.' } } }
          : { status: 200, body: savedDetail() },
      [`DELETE /api/segments/${SEGMENT_ID}`]: () => {
        deleted = true;
        return { status: 204 };
      },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Delete segment' }));
    expect(deleted).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Click again to delete' }));
    expect(await screen.findByText('Segment list')).toBeInTheDocument();
    expect(fetch.router.state.location.pathname).toBe('/app/segments');
    expect(deleted).toBe(true);
  });
});

function savedDetail({ tagId = TAG_ID, problemCount = 0 } = {}): SegmentDetail {
  return {
    id: SEGMENT_ID,
    name: 'VIPs',
    description: null,
    conditionCount: 1,
    problemCount,
    lastCount: null,
    lastCountedAt: null,
    updatedAt: '2026-01-01T00:00:00Z',
    createdAt: '2026-01-01T00:00:00Z',
    definition: {
      match: 'all',
      groups: [{ match: 'all', conditions: [{ kind: 'tag', op: 'has', tagId }] }],
    },
    problems: problemCount ? [{ group: 0, condition: 0, message: 'This tag was deleted' }] : [],
  };
}
