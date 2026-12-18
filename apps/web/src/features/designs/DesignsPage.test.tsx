import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DesignSummary, OrganisationRole } from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../test-utils';
import { meAs } from '../contacts/fixtures.test-helpers';
import DesignsPage from './DesignsPage';

afterEach(() => vi.unstubAllGlobals());

const ID = '11111111-1111-4111-8111-111111111111';
const NEW_ID = '22222222-2222-4222-8222-222222222222';
const design: DesignSummary = {
  id: ID,
  kind: 'design',
  category: null,
  description: '',
  name: 'Spring newsletter',
  revision: 3,
  rowCount: 4,
  updatedAt: new Date().toISOString(),
  updatedBy: { id: 'u1', name: 'Ada' },
};

function open(role: OrganisationRole, designs: DesignSummary[] = [design]) {
  const fetch = routeFetch({
    'GET /api/designs?kind=design': () => ({ status: 200, body: { designs } }),
    'POST /api/designs': () => ({ status: 201, body: { id: NEW_ID } }),
    [`POST /api/designs/${ID}/duplicate`]: () => ({ status: 201, body: { id: NEW_ID } }),
    [`DELETE /api/designs/${ID}`]: () => ({ status: 204 }),
  });
  const { router } = renderRoutes(
    [
      { path: '/designs', element: <DesignsPage /> },
      { path: '/app/designs/:id/edit', element: <p>Builder</p> },
    ],
    '/designs',
    (client) => client.setQueryData(['me'], meAs(role)),
  );
  return { fetch, router };
}

describe('DesignsPage', () => {
  it('lists designs with who edited them, and duplicates and deletes them', async () => {
    const { fetch } = open('owner');
    expect(await screen.findByRole('link', { name: 'Spring newsletter' })).toHaveAttribute(
      'href',
      `/app/designs/${ID}/edit`,
    );
    expect(screen.getByText(/4 sections · Edited .* by Ada/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate Spring newsletter' }));
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(`/api/designs/${ID}/duplicate`, expect.anything()),
    );
    const del = screen.getByRole('button', { name: 'Delete Spring newsletter' });
    fireEvent.click(del);
    expect(fetch).not.toHaveBeenCalledWith(
      `/api/designs/${ID}`,
      expect.objectContaining({ method: 'DELETE' }),
    );
    fireEvent.click(del); // second press confirms
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        `/api/designs/${ID}`,
        expect.objectContaining({ method: 'DELETE' }),
      ),
    );
  });

  it('creates a design and opens the builder', async () => {
    const { router } = open('designer', []);
    expect(await screen.findByText('No email designs yet')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'New email design' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/app/designs/${NEW_ID}/edit`));
  });

  it('hides changes from read-only members', async () => {
    open('read_only');
    await screen.findByRole('link', { name: 'Spring newsletter' });
    expect(screen.queryByRole('button', { name: 'New email design' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Duplicate|Delete/ })).not.toBeInTheDocument();
  });
});
