import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { RenderPoolError } from '@mailora/email';
import { fillMergeFields, starterDocument, type EmailPreview } from '@mailora/shared';
import {
  ORIGIN,
  as,
  createTestContext,
  register,
  resetDatabase,
  type TestContext,
} from './helpers.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx.close());
beforeEach(async () => resetDatabase(ctx.owner));

async function tenant(name = 'Alice') {
  const r = await register(ctx.app, { name, organisationName: `${name} Org` });
  return as(ctx.app, r.cookie);
}

function withText(text: string) {
  const doc = starterDocument();
  const block = doc.rows[0]!.columns[0]!.blocks[1]!;
  if (block.type === 'text') block.content = [{ type: 'paragraph', children: [{ text }] }];
  return doc;
}

describe('POST /api/email/preview', () => {
  it('renders HTML and text with design issues', async () => {
    const api = await tenant();
    const res = await api('POST', '/api/email/preview', {
      document: starterDocument(),
      subject: 'Welcome aboard',
    });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json<EmailPreview>();
    expect(body.html).toMatch(/^<!doctype html>/i);
    expect(body.html).toContain('<title>Welcome aboard</title>');
    const filled = fillMergeFields(
      body.html,
      body.merge,
      { 'contact.first_name': 'Ann', unsubscribe_url: 'https://mailora.example/u/1' },
      'html',
    );
    expect(filled).toContain('Hello Ann');
    expect(filled).toContain('href="https://mailora.example/u/1"');
    expect(fillMergeFields(body.text, body.merge, {}, 'text')).toContain('Hello there');
    expect(body.sizeBytes).toBeGreaterThan(1000);
    expect(body.issues.map((i) => i.code).sort()).toEqual(['LINK_MISSING', 'PREHEADER_MISSING']);
    // The first render starts the worker and loads MJML (about 1 s, more on a busy machine).
  }, 30_000);

  it("checks merge tags against the organisation's own custom fields", async () => {
    const alice = await tenant('Alice');
    const bob = await tenant('Bob');
    const field = await alice('POST', '/api/custom-fields', {
      label: 'Plan',
      key: 'plan',
      type: 'text',
    });
    expect(field.statusCode, field.body).toBe(201);
    const doc = withText('Your plan: {{contact.plan}}');
    const codes = async (api: typeof alice) =>
      (await api('POST', '/api/email/preview', { document: doc }))
        .json<EmailPreview>()
        .issues.map((i) => i.code);
    expect(await codes(alice)).not.toContain('MERGE_TAG_UNKNOWN');
    expect(await codes(bob)).toContain('MERGE_TAG_UNKNOWN');
  });

  it('rejects invalid designs with the path of each problem', async () => {
    const api = await tenant();
    const doc = starterDocument();
    const button = doc.rows[0]!.columns[0]!.blocks[2]!;
    if (button.type === 'button') button.href = 'javascript:alert(1)';
    const res = await api('POST', '/api/email/preview', { document: doc });
    expect(res.statusCode).toBe(400);
    const body = res.json<{ error: { code: string; fieldErrors: Record<string, string[]> } }>();
    expect(body.error.code).toBe('VALIDATION_FAILED');
    expect(Object.keys(body.error.fieldErrors)).toEqual([
      'document.rows.0.columns.0.blocks.2.href',
    ]);

    const missing = await api('POST', '/api/email/preview', {});
    expect(missing.statusCode).toBe(400);
  });

  it('requires a signed-in user', async () => {
    const anon = await ctx.app.inject({
      method: 'POST',
      url: '/api/email/preview',
      headers: { origin: ORIGIN },
      payload: { document: starterDocument() },
    });
    expect(anon.statusCode).toBe(401);
  });

  it('allows one render at a time per user', async () => {
    const api = await tenant();
    const render = ctx.app.renderer.render;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    try {
      ctx.app.renderer.render = async (...args) => {
        await gate;
        return render(...args);
      };
      // Sent together: none may slip past the check while another is still loading fields.
      const pending = Array.from({ length: 6 }, () =>
        api('POST', '/api/email/preview', { document: starterDocument() }),
      );
      await new Promise((r) => setTimeout(r, 100));
      release();
      const codes = (await Promise.all(pending)).map((r) => r.statusCode).sort();
      expect(codes).toEqual([200, 429, 429, 429, 429, 429]);
      const third = await api('POST', '/api/email/preview', { document: starterDocument() });
      expect(third.statusCode).toBe(200);
    } finally {
      ctx.app.renderer.render = render;
    }
  });

  it('rejects control characters in the subject', async () => {
    const api = await tenant();
    const res = await api('POST', '/api/email/preview', {
      document: starterDocument(),
      subject: 'Hi\r\nBcc: x@evil.example',
    });
    expect(res.statusCode).toBe(400);
  });

  it('limits previews to 60 a minute per user', async () => {
    const api = await tenant();
    const codes: number[] = [];
    for (let i = 0; i < 61; i++) {
      codes.push(
        (await api('POST', '/api/email/preview', { document: starterDocument() })).statusCode,
      );
    }
    expect(codes.slice(0, 60).every((c) => c === 200)).toBe(true);
    expect(codes[60]).toBe(429);
  });

  it('maps renderer failures to clear errors', async () => {
    const api = await tenant();
    const render = ctx.app.renderer.render;
    try {
      for (const [code, status] of [
        ['RENDER_BUSY', 503],
        ['RENDER_TIMEOUT', 503],
        ['RENDER_FAILED', 500],
      ] as const) {
        ctx.app.renderer.render = () => Promise.reject(new RenderPoolError(code, 'x'));
        const res = await api('POST', '/api/email/preview', { document: starterDocument() });
        expect(res.statusCode).toBe(status);
        expect(res.json<{ error: { code: string } }>().error.code).toBe(code);
      }
    } finally {
      ctx.app.renderer.render = render;
    }
  });

  it('refuses oversized requests', async () => {
    const api = await tenant();
    const res = await api('POST', '/api/email/preview', {
      document: withText('x'.repeat(300 * 1024)),
    });
    expect(res.statusCode).toBe(413);
  });
});
