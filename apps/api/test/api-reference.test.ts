import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderApiReference, type OpenApiDocument } from '../src/docs/api-reference.js';
import { createTestContext, type TestContext } from './helpers.js';

// docs/technical/api-reference.md is generated from the code; this keeps the
// two in step. After changing routes, the OpenAPI document or permissions run:
//   UPDATE_API_REFERENCE=1 npx vitest run test/api-reference.test.ts
const here = path.dirname(fileURLToPath(import.meta.url));
const page = path.resolve(here, '../../../docs/technical/api-reference.md');

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx.close());

describe('generated API reference', () => {
  it('matches the routes, OpenAPI document and permissions in the code', async () => {
    await ctx.app.ready();
    const res = await ctx.app.inject({ method: 'GET', url: '/api/v1/openapi.json' });
    const doc = res.json<OpenApiDocument>();
    const expected = renderApiReference(ctx.app.routeList, doc);
    expect(ctx.app.routeList.length).toBeGreaterThan(150);
    if (process.env.UPDATE_API_REFERENCE === '1') writeFileSync(page, expected);
    const committed = existsSync(page) ? readFileSync(page, 'utf8') : '';
    expect(
      committed === expected,
      'docs/technical/api-reference.md is out of date: run UPDATE_API_REFERENCE=1 npx vitest run test/api-reference.test.ts in apps/api',
    ).toBe(true);
  });
});
