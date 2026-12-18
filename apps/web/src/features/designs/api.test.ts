import { afterEach, describe, expect, it, vi } from 'vitest';
import { starterDocument } from '@mailora/shared';
import { previewEmail } from './api';

afterEach(() => vi.unstubAllGlobals());

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('previewEmail', () => {
  it('waits and retries while another preview for this user is rendering', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json(429, { error: { code: 'RENDER_IN_PROGRESS', message: 'Busy' } }))
      .mockResolvedValueOnce(json(200, { html: '<p>ok</p>' }));
    vi.stubGlobal('fetch', fetch);
    await expect(previewEmail(starterDocument(), { waitMs: 1 })).resolves.toMatchObject({
      html: '<p>ok</p>',
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('does not retry other errors, and gives up after a few tries', async () => {
    const limited = vi
      .fn()
      .mockResolvedValue(json(429, { error: { code: 'RATE_LIMITED', message: 'Slow down' } }));
    vi.stubGlobal('fetch', limited);
    await expect(previewEmail(starterDocument(), { waitMs: 1 })).rejects.toMatchObject({
      status: 429,
    });
    expect(limited).toHaveBeenCalledTimes(1);
    const busy = vi.fn(() =>
      Promise.resolve(json(429, { error: { code: 'RENDER_IN_PROGRESS', message: 'Busy' } })),
    );
    vi.stubGlobal('fetch', busy);
    await expect(previewEmail(starterDocument(), { attempts: 3, waitMs: 1 })).rejects.toMatchObject(
      { code: 'RENDER_IN_PROGRESS' },
    );
    expect(busy).toHaveBeenCalledTimes(3);
  });
});
