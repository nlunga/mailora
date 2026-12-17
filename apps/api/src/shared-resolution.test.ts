import { expect, it } from 'vitest';
import * as resolved from '@mailora/shared';

it('runs tests against the shared package sources, not a stale dist build', async () => {
  // A computed specifier keeps tsc from pulling the sources into this program.
  const sourceUrl = new URL('../../../packages/shared/src/index.ts', import.meta.url).href;
  const source = (await import(sourceUrl)) as typeof resolved;
  // Identical module instances only if `@mailora/shared` resolved to src/.
  expect(resolved.loginSchema).toBe(source.loginSchema);
});
