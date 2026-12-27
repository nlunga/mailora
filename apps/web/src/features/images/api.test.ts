import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import { retryWhenBusy } from './api';

const busy = () => new ApiError(503, 'BUSY', 'Mailora is processing other images.');

describe('retryWhenBusy', () => {
  it('tries again while the server is busy, then returns the answer', async () => {
    const send = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(busy())
      .mockRejectedValueOnce(busy())
      .mockResolvedValue('saved');
    await expect(retryWhenBusy(send, 0)).resolves.toBe('saved');
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('gives up after the last try, and does not retry other errors', async () => {
    const always = vi.fn<() => Promise<string>>().mockRejectedValue(busy());
    await expect(retryWhenBusy(always, 0, 3)).rejects.toMatchObject({ code: 'BUSY' });
    expect(always).toHaveBeenCalledTimes(3);
    const forbidden = vi
      .fn<() => Promise<string>>()
      .mockRejectedValue(new ApiError(403, 'FORBIDDEN', 'No.'));
    await expect(retryWhenBusy(forbidden, 0)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(forbidden).toHaveBeenCalledTimes(1);
  });
});
