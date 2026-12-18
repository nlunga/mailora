import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  defaultBrandKit,
  starterDocument,
  type BrandKitSummary,
  type DesignSummary,
  type LibraryTemplate,
  type OrganisationRole,
} from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../test-utils';
import { meAs } from '../contacts/fixtures.test-helpers';
import TemplatesPage from './TemplatesPage';

afterEach(() => vi.unstubAllGlobals());

const NEW_ID = '22222222-2222-4222-8222-222222222222';
const KIT_ID = '33333333-3333-4333-8333-333333333333';
const library: LibraryTemplate[] = [
  {
    key: 'warm-welcome',
    name: 'Welcome email',
    category: 'welcome',
    description: 'Greet new subscribers',
    document: starterDocument(),
  },
  {
    key: 'event-invitation',
    name: 'Event invitation',
    category: 'event',
    description: 'Date, time and place',
    document: starterDocument(),
  },
];
const kit: BrandKitSummary = {
  id: KIT_ID,
  name: 'Acme',
  isDefault: true,
  kit: {
    ...defaultBrandKit(),
    button: { backgroundColor: '#e8590c', textColor: '#ffffff', borderRadius: 20, fontWeight: 700 },
  },
  updatedAt: new Date().toISOString(),
};
const ownTemplate: DesignSummary = {
  id: '44444444-4444-4444-8444-444444444444',
  kind: 'template',
  name: 'House newsletter',
  category: 'newsletter',
  description: 'Our monthly layout',
  revision: 2,
  rowCount: 3,
  updatedAt: new Date().toISOString(),
  updatedBy: { id: 'u1', name: 'Ada' },
};

function open(role: OrganisationRole, path = '/templates') {
  const created: unknown[] = [];
  const fetch = routeFetch({
    'GET /api/templates/library': () => ({ status: 200, body: { templates: library } }),
    'GET /api/designs?kind=template': () => ({ status: 200, body: { designs: [ownTemplate] } }),
    'GET /api/brand-kits': () => ({ status: 200, body: { brandKits: [kit] } }),
    [`GET /api/designs/${ownTemplate.id}`]: () => ({
      status: 200,
      body: { ...ownTemplate, document: starterDocument(), createdAt: ownTemplate.updatedAt },
    }),
    'POST /api/designs': (body) => {
      created.push(body);
      return { status: 201, body: { id: NEW_ID } };
    },
  });
  const { router } = renderRoutes(
    [
      { path: '/templates', element: <TemplatesPage /> },
      { path: '/app/designs/:id/edit', element: <p>Builder</p> },
    ],
    path,
    (client) => client.setQueryData(['me'], meAs(role)),
  );
  return { fetch, router, created };
}

const cards = () => screen.getAllByRole('listitem');

describe('TemplatesPage', () => {
  it('searches and filters the built-in templates', async () => {
    open('owner');
    await screen.findByText('Welcome email');
    expect(cards()).toHaveLength(2);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search templates' }), {
      target: { value: 'date, time' },
    });
    expect(cards()).toHaveLength(1);
    expect(cards()[0]).toHaveTextContent('Event invitation');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search templates' }), {
      target: { value: '' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Category' }), {
      target: { value: 'welcome' },
    });
    expect(cards()).toHaveLength(1);
    expect(cards()[0]).toHaveTextContent('Welcome emails');
  });

  it('creates an email from a template with the default brand kit applied', async () => {
    const { router, created } = open('designer');
    await screen.findByText('Welcome email');
    fireEvent.click(within(cards()[0]!).getByRole('button', { name: 'Use template' }));
    const dialog = await screen.findByRole('dialog', { name: 'Use this template' });
    const select = await within(dialog).findByRole('combobox', { name: 'Brand kit' });
    expect(select).toHaveValue(KIT_ID);
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Email name' }), {
      target: { value: 'March welcome' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create email' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/app/designs/${NEW_ID}/edit`));
    const body = created[0] as { name: string; document: ReturnType<typeof starterDocument> };
    expect(body.name).toBe('March welcome');
    expect(body.document.settings.brandKitId).toBe(KIT_ID);
    const button = body.document.rows[0]!.columns[0]!.blocks.find((b) => b.type === 'button');
    expect(button).toMatchObject({ backgroundColor: '#e8590c', borderRadius: 20 });
  });

  it("can keep the template's own style, and uses saved templates the same way", async () => {
    const { created } = open('owner', '/templates?tab=yours');
    expect(await screen.findByRole('link', { name: 'House newsletter' })).toHaveAttribute(
      'href',
      `/app/designs/${ownTemplate.id}/edit`,
    );
    expect(screen.getByText(/Edited .* by Ada/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Use template' }));
    const dialog = await screen.findByRole('dialog', { name: 'Use this template' });
    fireEvent.change(await within(dialog).findByRole('combobox', { name: 'Brand kit' }), {
      target: { value: '' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create email' }));
    await waitFor(() => expect(created).toHaveLength(1));
    const body = created[0] as { name: string; document: ReturnType<typeof starterDocument> };
    expect(body.name).toBe('House newsletter');
    expect(body.document).toEqual(starterDocument());
  });

  it('lets read-only members browse and preview, but not create', async () => {
    open('read_only');
    await screen.findByText('Welcome email');
    expect(screen.queryByRole('button', { name: 'Use template' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New template' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Preview Welcome email' })).toBeInTheDocument();
  });
});
