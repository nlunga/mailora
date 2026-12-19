import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import {
  starterDocument,
  type DesignSaved,
  type DesignUpdateInput,
  type EmailDocument,
} from '@mailora/shared';
import { ApiError } from '../../../lib/api';
import { updateSettings } from './model';
import { useAutosave, type DesignMeta } from './use-autosave';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setup(save: (input: DesignUpdateInput) => Promise<DesignSaved>, enabled = true) {
  const initial = starterDocument();
  const hook = renderHook(
    ({ doc, name }: { doc: EmailDocument; name: string }) =>
      useAutosave({ initialRevision: 1, doc, name, save, enabled, delayMs: 1000, maxWaitMs: 5000 }),
    { initialProps: { doc: initial, name: 'Welcome' } },
  );
  let doc = initial;
  let name = 'Welcome';
  const change = (preheader: string) => {
    doc = updateSettings(doc, { preheader });
    hook.rerender({ doc, name });
  };
  const rename = (next: string) => {
    name = next;
    hook.rerender({ doc, name });
  };
  return { hook, change, rename, initial };
}

const ok = (revision: number): DesignSaved => ({ revision, updatedAt: new Date(0).toISOString() });

describe('useAutosave', () => {
  it('saves after a quiet period, sending only what changed and the revision', async () => {
    const save = vi.fn((input: DesignUpdateInput) => Promise.resolve(ok(input.revision + 1)));
    const { hook, change, rename } = setup(save);
    expect(hook.result.current.status).toBe('saved');
    change('a');
    change('ab');
    expect(hook.result.current.status).toBe('pending');
    await act(() => vi.advanceTimersByTimeAsync(999));
    expect(save).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]![0]).toMatchObject({ revision: 1 });
    expect(save.mock.calls[0]![0].document!.settings.preheader).toBe('ab');
    expect(save.mock.calls[0]![0]).not.toHaveProperty('name');
    expect(hook.result.current.status).toBe('saved');

    rename('Hello');
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(save.mock.calls[1]![0]).toEqual({ revision: 2, name: 'Hello' });
  });

  it('saves during continuous editing after the maximum wait', async () => {
    const save = vi.fn(() => Promise.resolve(ok(2)));
    const { change } = setup(save);
    for (let i = 0; i < 12; i++) {
      change(`v${i}`);
      await act(() => vi.advanceTimersByTimeAsync(500));
    }
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('keeps one save in flight and saves later changes right after it', async () => {
    const first = deferred<DesignSaved>();
    const save = vi
      .fn<(input: DesignUpdateInput) => Promise<DesignSaved>>()
      .mockReturnValueOnce(first.promise)
      .mockImplementation((input) => Promise.resolve(ok(input.revision + 1)));
    const { hook, change } = setup(save);
    change('one');
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(hook.result.current.status).toBe('saving');
    change('two');
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => first.resolve(ok(2)));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1]![0]).toMatchObject({ revision: 2 });
    expect(save.mock.calls[1]![0].document!.settings.preheader).toBe('two');
    expect(hook.result.current.status).toBe('saved');
  });

  it('stops saving on a revision conflict', async () => {
    const save = vi.fn(() =>
      Promise.reject(new ApiError(409, 'REVISION_CONFLICT', 'Changed somewhere else.')),
    );
    const { hook, change } = setup(save);
    change('x');
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(hook.result.current.status).toBe('conflict');
    expect(hook.result.current.message).toBe('Changed somewhere else.');
    change('y');
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('retries network failures with backoff', async () => {
    const save = vi
      .fn<() => Promise<DesignSaved>>()
      .mockRejectedValueOnce(new ApiError(0, 'NETWORK_ERROR', 'Offline'))
      .mockRejectedValueOnce(new ApiError(503, 'UNAVAILABLE', 'Down'))
      .mockResolvedValue(ok(2));
    const { hook, change } = setup(save);
    change('x');
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(hook.result.current.status).toBe('error');
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(save).toHaveBeenCalledTimes(2);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(save).toHaveBeenCalledTimes(3);
    expect(hook.result.current.status).toBe('saved');
  });

  it('does not retry a design that is too large, until it changes', async () => {
    const save = vi
      .fn<() => Promise<DesignSaved>>()
      .mockRejectedValueOnce(new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Too large'))
      .mockResolvedValue(ok(2));
    const { hook, change } = setup(save);
    change('x');
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(hook.result.current.status).toBe('invalid');
    expect(hook.result.current.message).toMatch(/too large to save/);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(save).toHaveBeenCalledTimes(1);
    change('y');
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(save).toHaveBeenCalledTimes(2);
    expect(hook.result.current.status).toBe('saved');
  });

  it('does not loop on a design the API refuses as invalid', async () => {
    const save = vi
      .fn<() => Promise<DesignSaved>>()
      .mockRejectedValueOnce(
        new ApiError(400, 'VALIDATION_FAILED', 'The email design has problems.', {
          'document.rows': ['Bad'],
        }),
      )
      .mockResolvedValue(ok(2));
    const { hook, change } = setup(save);
    change('x');
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(hook.result.current.status).toBe('invalid');
    expect(hook.result.current.problems).toEqual({ 'document.rows': ['Bad'] });
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('does not send an invalid document, and reports its problems', async () => {
    const save = vi.fn(() => Promise.resolve(ok(2)));
    const { hook, initial } = setup(save);
    const broken = { ...initial, settings: { ...initial.settings, textColor: 'red' } };
    hook.rerender({ doc: broken, name: 'Welcome' });
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(save).not.toHaveBeenCalled();
    expect(hook.result.current.status).toBe('invalid');
    expect(Object.keys(hook.result.current.problems)).toContain('document.settings.textColor');
  });

  it('does nothing when disabled (read-only)', async () => {
    const save = vi.fn(() => Promise.resolve(ok(2)));
    const { change } = setup(save, false);
    change('x');
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(save).not.toHaveBeenCalled();
  });

  it('saves edits made during an in-flight save when the builder closes', async () => {
    const first = deferred<DesignSaved>();
    const save = vi
      .fn<(input: DesignUpdateInput) => Promise<DesignSaved>>()
      .mockReturnValueOnce(first.promise)
      .mockImplementation((input) => Promise.resolve(ok(input.revision + 1)));
    const { hook, change } = setup(save);
    change('a');
    await act(() => vi.advanceTimersByTimeAsync(1000));
    change('ab');
    hook.unmount();
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => first.resolve(ok(2)));
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1]![0]).toMatchObject({ revision: 2 });
    expect(save.mock.calls[1]![0].document!.settings.preheader).toBe('ab');
  });

  it('stops for good when the design was deleted, edit rights were removed or its campaign was scheduled', async () => {
    for (const [status, code] of [
      [404, 'X'],
      [403, 'X'],
      [409, 'CAMPAIGN_LOCKED'],
    ] as const) {
      const save = vi.fn(() => Promise.reject(new ApiError(status, code, 'No')));
      const { hook, change } = setup(save);
      change('x');
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(hook.result.current.status).toBe('failed');
      change('y');
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(save).toHaveBeenCalledTimes(1);
      hook.unmount();
    }
  });

  it('saves pending changes when the builder closes', async () => {
    const save = vi.fn(() => Promise.resolve(ok(2)));
    const { hook, change } = setup(save);
    change('x');
    hook.unmount();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("saves a template's details with the design, only when they change", async () => {
    const save = vi.fn((input: DesignUpdateInput) => Promise.resolve(ok(input.revision + 1)));
    const initial = starterDocument();
    const props = (category: DesignMeta['category'], description: string) => ({
      meta: { category, description },
    });
    const hook = renderHook(
      ({ meta }: { meta: DesignMeta }) =>
        useAutosave({
          initialRevision: 1,
          doc: initial,
          name: 'T',
          meta,
          save,
          enabled: true,
          delayMs: 1000,
        }),
      { initialProps: props(null, '') },
    );
    hook.rerender(props(null, ''));
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(save).not.toHaveBeenCalled();
    hook.rerender(props('promotion', 'Spring sale layout'));
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(save.mock.calls[0]![0]).toEqual({
      revision: 1,
      category: 'promotion',
      description: 'Spring sale layout',
    });
  });

  it('settles: saves pending changes and resolves with the saved revision', async () => {
    const save = vi.fn((input: DesignUpdateInput) => Promise.resolve(ok(input.revision + 1)));
    const { hook, change } = setup(save);
    await expect(hook.result.current.settle()).resolves.toBe(1);
    change('pending');
    let revision: number | undefined;
    await act(async () => {
      revision = await hook.result.current.settle();
    });
    expect(revision).toBe(2);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('settle rejects when the design cannot be saved', async () => {
    const save = vi.fn(() =>
      Promise.reject(new ApiError(409, 'REVISION_CONFLICT', 'Changed elsewhere', {})),
    );
    const { hook, change } = setup(save);
    change('x');
    await act(async () => {
      await expect(hook.result.current.settle()).rejects.toThrow(/cannot be saved/);
    });
    expect(hook.result.current.status).toBe('conflict');
  });
});
