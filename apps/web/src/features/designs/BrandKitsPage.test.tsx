import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultBrandKit, type BrandKitSummary, type OrganisationRole } from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../test-utils';
import { meAs } from '../contacts/fixtures.test-helpers';
import BrandKitsPage from './BrandKitsPage';

afterEach(() => vi.unstubAllGlobals());

const kit = (id: string, name: string, isDefault: boolean): BrandKitSummary => ({
  id,
  name,
  isDefault,
  kit: defaultBrandKit(),
  updatedAt: new Date().toISOString(),
});
const A = '55555555-5555-4555-8555-555555555555';
const B = '66666666-6666-4666-8666-666666666666';

function open(
  role: OrganisationRole,
  kits: BrandKitSummary[],
  unreadable: Array<{ id: string; name: string }> = [],
) {
  const sent: Array<{ key: string; body: unknown }> = [];
  const record = (key: string, status: number) => (body: unknown) => {
    sent.push({ key, body });
    return { status, body: { id: A } };
  };
  const fetch = routeFetch({
    'GET /api/brand-kits': () => ({ status: 200, body: { brandKits: kits, unreadable } }),
    [`DELETE /api/brand-kits/${B}`]: record('delete', 204),
    'POST /api/brand-kits': record('create', 201),
    [`PATCH /api/brand-kits/${B}`]: record('patch', 204),
  });
  renderRoutes([{ path: '/brand', element: <BrandKitsPage /> }], '/brand', (client) =>
    client.setQueryData(['me'], meAs(role)),
  );
  return { fetch, sent };
}

describe('BrandKitsPage', () => {
  it('lists kits it cannot read apart, offering only to delete them (AUD-131)', async () => {
    const { sent } = open('designer', [kit(A, 'Main', true)], [{ id: B, name: 'Future kit' }]);
    expect(await screen.findByText(/saved in a form this version cannot read/)).toBeInTheDocument();
    // Two presses: arm, then confirm.
    fireEvent.click(screen.getByRole('button', { name: 'Delete Future kit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete Future kit' }));
    await waitFor(() => expect(sent.map((s) => s.key)).toEqual(['delete']));
  });

  it('creates a kit, refusing unsafe logo addresses', async () => {
    const { sent } = open('designer', []);
    fireEvent.click(await screen.findByRole('button', { name: 'New brand kit' }));
    const dialog = screen.getByRole('dialog', { name: 'New brand kit' });
    const field = (name: string) => within(dialog).getByRole('textbox', { name });
    fireEvent.change(field('Name'), { target: { value: 'Acme' } });
    fireEvent.change(field('Image address'), { target: { value: 'javascript:alert(1)' } });
    fireEvent.change(field('Alt text'), { target: { value: 'Acme' } });
    expect(within(dialog).getByRole('button', { name: 'Save brand kit' })).toBeDisabled();
    expect(within(dialog).getByText(/logo src/)).toBeInTheDocument();

    fireEvent.change(field('Image address'), { target: { value: 'https://cdn.example/logo.png' } });
    fireEvent.change(field('Button colour'), { target: { value: '#E8590C' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save brand kit' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.body).toMatchObject({
      name: 'Acme',
      isDefault: false,
      kit: {
        logo: { src: 'https://cdn.example/logo.png', alt: 'Acme', width: 140 },
        button: { backgroundColor: '#e8590c' },
      },
    });
  });

  it('shows the default and makes another kit the default', async () => {
    const { sent } = open('owner', [kit(A, 'Main', true), kit(B, 'Seasonal', false)]);
    await screen.findByText('Main');
    expect(screen.getAllByText('Default', { exact: true })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Make default' }));
    await waitFor(() => expect(sent).toEqual([{ key: 'patch', body: { isDefault: true } }]));
  });

  it('hides changes from read-only members', async () => {
    open('read_only', [kit(A, 'Main', true)]);
    await screen.findByText('Main');
    expect(screen.queryByRole('button', { name: 'New brand kit' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit Main' })).not.toBeInTheDocument();
  });
});
