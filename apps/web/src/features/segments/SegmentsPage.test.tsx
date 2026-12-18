import { fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OrganisationRole } from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../test-utils';
import { meAs, SEGMENT_ID, segmentsBody } from '../contacts/fixtures.test-helpers';
import SegmentsPage from './SegmentsPage';

afterEach(() => vi.unstubAllGlobals());

function open(role: OrganisationRole, segments = segmentsBody.segments) {
  let counted = false;
  const fetch = routeFetch({
    'GET /api/segments': () => ({
      status: 200,
      body: {
        segments: segments.map((s) =>
          counted ? { ...s, lastCount: 99, lastCountedAt: new Date().toISOString() } : s,
        ),
      },
    }),
    [`POST /api/segments/${SEGMENT_ID}/count`]: () => {
      counted = true;
      return { status: 200, body: { count: 99, countedAt: new Date().toISOString() } };
    },
  });
  renderRoutes([{ path: '/segments', element: <SegmentsPage /> }], '/segments', (client) =>
    client.setQueryData(['me'], meAs(role)),
  );
  return fetch;
}

describe('SegmentsPage', () => {
  it('lists segments with their last count and recounts on request', async () => {
    open('owner');
    expect(await screen.findByRole('link', { name: 'Big accounts' })).toHaveAttribute(
      'href',
      `/app/segments/${SEGMENT_ID}`,
    );
    expect(screen.getByText('More than 50 seats')).toBeInTheDocument();
    expect(screen.getByText('12')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'New segment' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Count contacts in Big accounts' }));
    expect(await screen.findByText('99')).toBeInTheDocument();
    expect(screen.getByText(/just now/)).toBeInTheDocument();
  });

  it('flags segments that need editing and hides creation from read-only users', async () => {
    open('read_only', [{ ...segmentsBody.segments[0]!, problemCount: 1 }]);
    expect(await screen.findByText('Needs editing')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Count contacts/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'New segment' })).not.toBeInTheDocument();
  });
});
