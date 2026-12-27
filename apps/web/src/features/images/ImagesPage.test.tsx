import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ImagePage, ImageSummary, OrganisationRole } from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../test-utils';
import { meAs } from '../contacts/fixtures.test-helpers';
import ImagesPage from './ImagesPage';
import { ChooseImageButton } from './ImagePickerDialog';

afterEach(() => vi.unstubAllGlobals());

const A = '55555555-5555-4555-8555-555555555555';
const image = (id: string, name: string, extra: Partial<ImageSummary> = {}): ImageSummary => ({
  id,
  name,
  alt: '',
  url: `http://localhost/i/ab/${'a'.repeat(32)}.png`,
  contentType: 'image/png',
  width: 400,
  height: 200,
  bytes: 12_000,
  source: 'upload',
  createdAt: new Date().toISOString(),
  createdBy: { id: 'u1', name: 'Alice' },
  ...extra,
});
const page = (items: ImageSummary[], usedBytes = 12_000, limitBytes: number | null = 100_000_000) =>
  ({ items, nextCursor: null, storage: { usedBytes, limitBytes } }) satisfies ImagePage;

function open(role: OrganisationRole, items: ImageSummary[], extra = {}) {
  const sent: Array<{ key: string; body: unknown }> = [];
  const fetch = routeFetch({
    'GET /api/images': () => ({ status: 200, body: page(items) }),
    [`GET /api/images/${A}/usage`]: () => ({
      status: 200,
      body: {
        designs: [{ id: 'd1', name: 'Newsletter', kind: 'design' }],
        brandKits: [],
        forms: [],
      },
    }),
    [`PATCH /api/images/${A}`]: (body) => {
      sent.push({ key: 'patch', body });
      return { status: 200, body: { image: image(A, 'Hero') } };
    },
    [`DELETE /api/images/${A}`]: () => {
      sent.push({ key: 'delete', body: null });
      return { status: 204 };
    },
    ...extra,
  });
  renderRoutes([{ path: '/images', element: <ImagesPage /> }], '/images', (client) =>
    client.setQueryData(['me'], meAs(role)),
  );
  return { fetch, sent };
}

describe('ImagesPage', () => {
  it('lists images with the storage used', async () => {
    open('designer', [image(A, 'Logo')]);
    expect(await screen.findByRole('button', { name: 'Open Logo' })).toBeInTheDocument();
    expect(screen.getByText('12 KB of 100.0 MB image storage used')).toBeInTheDocument();
    expect(screen.getByRole('meter', { name: 'Image storage' })).toHaveAttribute(
      'aria-valuenow',
      '12000',
    );
  });

  it('uploads a chosen file as the raw body, and refuses other types before sending', async () => {
    const uploaded = image(A, 'photo');
    const { fetch } = open('designer', [], {
      'POST /api/images?name=photo.png': (body: unknown) => {
        expect(body).toBeInstanceOf(File);
        return { status: 201, body: { image: uploaded, duplicate: false } };
      },
    });
    await screen.findByText('No images yet');
    const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
    const svg = new File(['<svg/>'], 'x.svg', { type: 'image/svg+xml' });
    const png = new File(['png'], 'photo.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [svg, png] } });
    expect(
      await screen.findByText(/x\.svg: upload a JPEG, PNG, GIF or WebP image/),
    ).toBeInTheDocument();
    const posts = fetch.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(posts).toHaveLength(1);
    expect((posts[0]![1]!.headers as Record<string, string>)['Content-Type']).toBe('image/png');
    // A single upload opens the image.
    expect(await screen.findByRole('dialog', { name: 'photo' })).toBeInTheDocument();
  });

  it('imports from an https address only', async () => {
    const { fetch } = open('designer', [], {
      'POST /api/images/import': () => ({
        status: 201,
        body: { image: image(A, 'logo'), duplicate: false },
      }),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Import from address' }));
    const field = screen.getByRole('textbox', { name: 'Image address' });
    fireEvent.change(field, { target: { value: 'http://example.com/logo.png' } });
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    expect(await screen.findByText('Enter an address starting with https://')).toBeInTheDocument();
    fireEvent.change(field, { target: { value: 'https://example.com/logo.png' } });
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    await waitFor(() =>
      expect(fetch.mock.calls.some(([url]) => url === '/api/images/import')).toBe(true),
    );
  });

  it('renames, sets alt text, and warns where an image is used before deleting', async () => {
    const { sent } = open('designer', [image(A, 'Logo')]);
    fireEvent.click(await screen.findByRole('button', { name: 'Open Logo' }));
    const dialog = screen.getByRole('dialog', { name: 'Logo' });
    expect(await within(dialog).findByText('Newsletter')).toBeInTheDocument();
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Name' }), {
      target: { value: 'Hero' },
    });
    fireEvent.change(within(dialog).getByRole('textbox', { name: /Default alt text/ }), {
      target: { value: 'Our team' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(sent).toEqual([{ key: 'patch', body: { name: 'Hero', alt: 'Our team' } }]),
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Open Logo' }));
    const again = screen.getByRole('dialog', { name: 'Logo' });
    await within(again).findByText('Newsletter');
    fireEvent.click(within(again).getByRole('button', { name: 'Delete image' }));
    fireEvent.click(within(again).getByRole('button', { name: 'Delete (used in 1)' }));
    await waitFor(() => expect(sent.map((s) => s.key)).toContain('delete'));
  });

  it('lets read-only members look but not change', async () => {
    open('read_only', [image(A, 'Logo')]);
    fireEvent.click(await screen.findByRole('button', { name: 'Open Logo' }));
    expect(screen.queryByRole('button', { name: 'Upload images' })).not.toBeInTheDocument();
    const dialog = screen.getByRole('dialog', { name: 'Logo' });
    expect(within(dialog).queryByRole('button', { name: 'Delete image' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('textbox', { name: 'Name' })).not.toBeInTheDocument();
  });
});

describe('ChooseImageButton', () => {
  it('opens the library and returns the image picked', async () => {
    routeFetch({ 'GET /api/images': () => ({ status: 200, body: page([image(A, 'Logo')]) }) });
    const onPick = vi.fn();
    renderRoutes([{ path: '/', element: <ChooseImageButton onPick={onPick} /> }], '/', (client) =>
      client.setQueryData(['me'], meAs('designer')),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Choose from library' }));
    const dialog = screen.getByRole('dialog', { name: 'Choose an image' });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Use Logo' }));
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ id: A }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
