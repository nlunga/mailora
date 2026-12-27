import { EventEmitter } from 'node:events';
import { existsSync, readdirSync, utimesSync, writeFileSync, mkdirSync } from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import { sql as sqlTag } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImagePage, ImageSummary, ImageUsage } from '@mailora/shared';
import { cleanUpStorage, sweepOrphanFiles } from '../src/jobs/storage-cleanup.js';
import { processImage } from '../src/modules/images/process.js';
import { fetchImage } from '../src/modules/images/fetch.js';
import type { DiskImageStore, ImageStore } from '../src/lib/storage/index.js';
import { COOKIE, ORIGIN, createTestContext, resetDatabase, type TestContext } from './helpers.js';
import { memberWithRole, tenant, type Tenant } from './tenant-helpers.js';

let ctx: TestContext;
let store: DiskImageStore;
beforeAll(async () => {
  ctx = await createTestContext(
    {},
    {
      images: { lookup: async () => [{ address: '93.184.215.14', family: 4 }] },
    },
  );
  store = ctx.app.imageStore as DiskImageStore;
});
afterAll(async () => ctx.close());
beforeEach(async () => resetDatabase(ctx.owner));
afterEach(() => vi.restoreAllMocks());

// ---- Sample images -------------------------------------------------------------

const photo = (width = 1600, height = 900) =>
  sharp({ create: { width, height, channels: 3, background: '#3366cc' } })
    .jpeg()
    .toBuffer();

/** A JPEG with camera and GPS details, stored rotated (EXIF orientation 6). */
const phoneShot = () =>
  sharp({ create: { width: 300, height: 200, channels: 3, background: '#aa3300' } })
    .withExif({
      IFD0: { Make: 'PhoneCo', Model: 'Camera 9' },
      IFD3: { GPSLatitudeRef: 'S', GPSLatitude: '33/1 55/1 0/1' },
    })
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();

const logo = () =>
  sharp({
    create: { width: 400, height: 200, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .png()
    .toBuffer();

const webp = () =>
  sharp({ create: { width: 200, height: 200, channels: 3, background: '#00aa55' } })
    .webp()
    .toBuffer();

async function animatedGif() {
  const frames = await Promise.all(
    ['#ff0000', '#00ff00', '#0000ff'].map((bg) =>
      sharp({ create: { width: 80, height: 60, channels: 3, background: bg } })
        .png()
        .toBuffer(),
    ),
  );
  return sharp(frames, { join: { animated: true } })
    .gif({ delay: [100, 100, 100] })
    .toBuffer();
}

const SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>',
);

// ---- Helpers -------------------------------------------------------------------

function upload(t: Tenant | { cookie: string }, body: Buffer, type = 'image/jpeg', name?: string) {
  return ctx.app.inject({
    method: 'POST',
    url: `/api/images${name ? `?name=${encodeURIComponent(name)}` : ''}`,
    headers: { origin: ORIGIN, 'content-type': type },
    cookies: { [COOKIE]: t.cookie },
    payload: body,
  });
}

async function uploaded(t: Tenant, body: Buffer, type = 'image/jpeg', name?: string) {
  const res = await upload(t, body, type, name);
  expect(res.statusCode, res.body).toBe(201);
  return res.json<{ image: ImageSummary; duplicate: boolean }>().image;
}

/** Every stored file, as its key. */
const storedFiles = () =>
  readdirSync(store.root, { recursive: true })
    .map(String)
    .filter((f) => /\.(jpg|png|gif)$/.test(f));

const keyOf = (image: ImageSummary) => new URL(image.url).pathname.replace(/^\/i\//, '');
const fileOf = (image: ImageSummary) => path.join(store.root, keyOf(image));

async function served(image: ImageSummary) {
  return ctx.app.inject({ method: 'GET', url: new URL(image.url).pathname });
}

/** Stands in for https.request, replying to each request in turn. */
function remote(
  replies: Array<{ status: number; headers?: Record<string, string>; body?: Buffer }>,
) {
  const seen: https.RequestOptions[] = [];
  vi.spyOn(https, 'request').mockImplementation(((
    options: https.RequestOptions,
    callback: (res: unknown) => void,
  ) => {
    seen.push(options);
    const reply = replies.shift() ?? { status: 500 };
    return Object.assign(new EventEmitter(), {
      end: () => {
        const res = Object.assign(Readable.from(reply.body ? [reply.body] : []), {
          statusCode: reply.status,
          headers: reply.headers ?? {},
        });
        callback(res);
      },
    });
  }) as never);
  return seen;
}

// ---- Uploads -------------------------------------------------------------------

describe('uploading images', () => {
  it('resizes a large photo to 1200 px wide JPEG, stores it and serves it', async () => {
    const t = await tenant(ctx);
    const image = await uploaded(t, await photo(), 'image/jpeg', 'Summer-sale_banner.jpg');
    expect(image).toMatchObject({
      name: 'Summer sale banner',
      contentType: 'image/jpeg',
      width: 1200,
      height: 675,
      source: 'upload',
      createdBy: { id: t.userId, name: 'Alice' },
    });
    expect(image.url).toMatch(/\/i\/[a-z0-9]{2}\/[A-Za-z0-9]{32}\.jpg$/);
    expect(existsSync(fileOf(image))).toBe(true);
    const res = await served(image);
    expect(res.statusCode).toBe(200);
    expect(res.headers).toMatchObject({
      'content-type': 'image/jpeg',
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    });
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.rawPayload.length).toBe(image.bytes);
  });

  it('removes camera and GPS details and applies the orientation', async () => {
    const t = await tenant(ctx);
    const original = await sharp(await phoneShot()).metadata();
    expect(original.exif).toBeDefined();
    const image = await uploaded(t, await phoneShot());
    // Stored rotated a quarter turn: 300×200 becomes 200×300.
    expect([image.width, image.height]).toEqual([200, 300]);
    const stored = await sharp((await served(image)).rawPayload).metadata();
    expect(stored.exif).toBeUndefined();
    expect(stored.orientation ?? 1).toBe(1);
    expect(stored.width).toBe(200);
  });

  it('keeps transparency as PNG, turns WebP into JPEG and keeps animations as GIF', async () => {
    const t = await tenant(ctx);
    const png = await uploaded(t, await logo(), 'image/png');
    expect(png).toMatchObject({ contentType: 'image/png', width: 400, height: 200 });
    expect((await sharp((await served(png)).rawPayload).metadata()).hasAlpha).toBe(true);

    const fromWebp = await uploaded(t, await webp(), 'image/webp');
    expect(fromWebp.contentType).toBe('image/jpeg');

    const gif = await uploaded(t, await animatedGif(), 'image/gif');
    expect(gif).toMatchObject({ contentType: 'image/gif', width: 80, height: 60 });
    expect((await sharp((await served(gif)).rawPayload, { animated: true }).metadata()).pages).toBe(
      3,
    );
  });

  it('goes by the bytes, not the stated type', async () => {
    const t = await tenant(ctx);
    // A PNG sent as image/jpeg is stored as what it is.
    expect((await uploaded(t, await logo(), 'image/jpeg')).contentType).toBe('image/png');
    // SVG (scripts), text dressed as a PNG and an empty body are refused.
    for (const [body, type] of [
      [SVG, 'image/svg+xml'],
      [Buffer.from('<html><script>alert(1)</script></html>'), 'image/png'],
      [Buffer.alloc(0), 'image/png'],
    ] as const) {
      const res = await upload(t, body, type);
      expect(res.statusCode, res.body).toBe(415);
    }
    // A JSON body is not an upload.
    const json = await t.api('POST', '/api/images', { url: 'x' });
    expect(json.statusCode).toBe(415);
    // Only the PNG was stored.
    expect(await ctx.owner.query('select 1 from images')).toHaveProperty('rowCount', 1);
  });

  it('refuses files over 10 MB and images with too many pixels', async () => {
    const t = await tenant(ctx);
    const big = Buffer.concat([await photo(10, 10), Buffer.alloc(10 * 1024 * 1024)]);
    expect((await upload(t, big)).statusCode).toBe(413);
    // 8000 × 6000 = 48 megapixels: small on disk, refused before decoding.
    const bomb = await sharp({
      create: { width: 8000, height: 6000, channels: 3, background: '#fff' },
    })
      .png({ compressionLevel: 9 })
      .toBuffer();
    expect(bomb.length).toBeLessThan(10 * 1024 * 1024);
    const res = await upload(t, bomb, 'image/png');
    expect(res.statusCode, res.body).toBe(413);
    expect(res.json().error.code).toBe('IMAGE_TOO_LARGE');
  });

  it('returns the library copy of an image uploaded twice', async () => {
    const t = await tenant(ctx);
    const body = await photo(500, 300);
    const first = await uploaded(t, body);
    const again = await upload(t, body);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ duplicate: true, image: { id: first.id } });
    const { rows } = await ctx.owner.query('select count(*)::int as n from images');
    expect(rows[0].n).toBe(1);
    // Another organisation gets its own copy.
    const other = await tenant(ctx, 'Bob');
    expect((await uploaded(other, body)).id).not.toBe(first.id);
  });

  it('refuses uploads beyond the plan storage limit with 402', async () => {
    const t = await tenant(ctx);
    await onTinyPlan(t, async () => {
      // Noise does not compress: about 0.4 MB stored each.
      const before = new Set(storedFiles());
      let refused: { statusCode: number; json: () => { error: { code: string } } } | null = null;
      for (let i = 0; i < 6 && !refused; i += 1) {
        const res = await upload(t, await noisy(i));
        if (res.statusCode !== 201) refused = res;
      }
      expect(refused?.statusCode).toBe(402);
      expect(refused?.json().error.code).toBe('PLAN_LIMIT');
      const page = (await t.api('GET', '/api/images')).json<ImagePage>();
      expect(page.storage.limitBytes).toBe(1_000_000);
      expect(page.storage.usedBytes).toBeLessThanOrEqual(1_000_000);
      // Nothing stored for the refused upload: every file on disk has a row.
      const files = storedFiles().filter((f) => !before.has(f));
      const rowsNow = await ctx.owner.query(
        'select storage_key from images where organisation_id = $1',
        [t.orgId],
      );
      expect(files.sort()).toEqual(rowsNow.rows.map((r) => r.storage_key).sort());
      // The meter rounds down to a tenth, so it is not shown full while uploads fit (AUD-428).
      const billing = (await t.api('GET', '/api/billing')).json<{
        meters: Array<{ key: string; used: number }>;
      }>();
      const meter = billing.meters.find((m) => m.key === 'imageStorageMb');
      expect(meter?.used).toBe(Math.floor((page.storage.usedBytes * 10) / 1_000_000) / 10);
      expect(meter?.used).toBeLessThan(1);
    });
  });

  it('holds to the storage limit when uploads arrive together', async () => {
    const t = await tenant(ctx);
    await onTinyPlan(t, async () => {
      const before = new Set(storedFiles());
      const bodies = await Promise.all([0, 1, 2, 3].map((i) => noisy(i)));
      const results = await Promise.all(bodies.map((b) => upload(t, b)));
      const codes = results.map((r) => r.statusCode).sort();
      expect(codes.filter((c) => c === 201).length).toBeGreaterThan(0);
      expect(codes.every((c) => c === 201 || c === 402)).toBe(true);
      const page = (await t.api('GET', '/api/images')).json<ImagePage>();
      expect(page.storage.usedBytes).toBeLessThanOrEqual(1_000_000);
      const files = storedFiles().filter((f) => !before.has(f));
      expect(files).toHaveLength(codes.filter((c) => c === 201).length);
    });
  });
});

// Noise does not compress: about 0.4 MB stored each.
const noisy = (seed: number) =>
  sharp({
    create: {
      width: 1200,
      height: 600,
      channels: 3,
      background: '#000',
      noise: { type: 'gaussian', mean: 128 + seed, sigma: 60 },
    },
  })
    .jpeg({ quality: 100 })
    .toBuffer();

/** Runs `work` with the tenant on a plan of 1 MB of image storage. */
async function onTinyPlan(t: Tenant, work: () => Promise<void>) {
  await ctx.owner.query(
    `insert into plans (key, name, price_minor, self_serve, limits)
       values ('t_img', 'Tiny', 0, false, $1)
       on conflict (key) do update set limits = excluded.limits`,
    [
      JSON.stringify({
        imageStorageMb: 1,
        contacts: null,
        monthlyEmails: null,
        users: null,
        audiences: null,
        automations: null,
        integrations: null,
        monthlyApiRequests: null,
      }),
    ],
  );
  await ctx.owner.query(
    `insert into organisation_subscriptions (organisation_id, plan_key, status, provider)
       values ($1, 't_img', 'active', 'manual')
       on conflict (organisation_id) do update set plan_key = 't_img', status = 'active'`,
    [t.orgId],
  );
  try {
    await work();
  } finally {
    await ctx.owner.query(`delete from organisation_subscriptions where plan_key = 't_img'`);
    await ctx.owner.query(`delete from plans where key = 't_img'`);
  }
}

describe('who may upload', () => {
  it('needs templates:write to upload, and templates:read to list', async () => {
    const { owner, cookie, api } = await memberWithRole(ctx, 'read_only');
    await uploaded(owner, await photo(100, 100));
    expect((await upload({ cookie }, await photo(120, 100))).statusCode).toBe(403);
    const page = (await api('GET', '/api/images')).json<ImagePage>();
    expect(page.items).toHaveLength(1);
    expect(
      (await api('POST', '/api/images/import', { url: 'https://example.com/a.png' })).statusCode,
    ).toBe(403);
  });

  it('requires a signed-in user', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/images',
      headers: { origin: ORIGIN, 'content-type': 'image/png' },
      payload: await logo(),
    });
    expect(res.statusCode).toBe(401);
  });
});

// ---- The library -----------------------------------------------------------------

describe('the image library', () => {
  it('lists newest first in pages, searches by name and reports storage', async () => {
    const t = await tenant(ctx);
    const a = await uploaded(t, await photo(100, 50), 'image/jpeg', 'Alpha');
    const b = await uploaded(t, await photo(110, 50), 'image/jpeg', 'Beta 100%');
    const page = (await t.api('GET', '/api/images')).json<ImagePage>();
    expect(page.items.map((i) => i.id)).toEqual([b.id, a.id]);
    expect(page.nextCursor).toBeNull();
    expect(page.storage.usedBytes).toBe(a.bytes + b.bytes);
    // Test organisations are on Enterprise (no limits) unless a test says otherwise.
    expect(page.storage.limitBytes).toBeNull();
    const found = (await t.api('GET', '/api/images?search=100%25')).json<ImagePage>();
    expect(found.items.map((i) => i.id)).toEqual([b.id]);
    expect((await t.api('GET', '/api/images?cursor=nope')).statusCode).toBe(400);
  });

  it('pages with a cursor', async () => {
    const t = await tenant(ctx);
    const first = await uploaded(t, await photo(60, 40));
    await ctx.owner.query(
      `insert into images (organisation_id, storage_key, name, content_type, width, height, bytes, sha256, source)
       select $1, lpad(g::text, 2, '0') || '/' || md5(g::text) || '.jpg', 'Bulk ' || g, 'image/jpeg', 10, 10, 100, md5(g::text), 'upload'
       from generate_series(1, 60) g`,
      [t.orgId],
    );
    const one = (await t.api('GET', '/api/images')).json<ImagePage>();
    expect(one.items).toHaveLength(60);
    expect(one.nextCursor).not.toBeNull();
    const two = (
      await t.api('GET', `/api/images?cursor=${encodeURIComponent(one.nextCursor!)}`)
    ).json<ImagePage>();
    const ids = new Set([...one.items, ...two.items].map((i) => i.id));
    expect(ids.size).toBe(61);
    expect(ids.has(first.id)).toBe(true);
  });

  it('renames and sets alt text; another organisation cannot see or change it', async () => {
    const t = await tenant(ctx);
    const image = await uploaded(t, await photo(100, 50));
    const res = await t.api('PATCH', `/api/images/${image.id}`, {
      name: ' Hero ',
      alt: 'People at a table',
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().image).toMatchObject({ name: 'Hero', alt: 'People at a table' });
    expect((await t.api('PATCH', `/api/images/${image.id}`, {})).statusCode).toBe(400);

    const other = await tenant(ctx, 'Bob');
    expect((await other.api('PATCH', `/api/images/${image.id}`, { name: 'Mine' })).statusCode).toBe(
      404,
    );
    expect((await other.api('DELETE', `/api/images/${image.id}`)).statusCode).toBe(404);
    expect((await other.api('GET', `/api/images/${image.id}/usage`)).statusCode).toBe(404);
    expect((await other.api('GET', '/api/images')).json<ImagePage>().items).toHaveLength(0);

    const { rows } = await ctx.owner.query(
      `select action from audit_logs where target_id = $1 order by created_at`,
      [image.id],
    );
    expect(rows.map((r) => r.action)).toEqual(['image.uploaded', 'image.updated']);
  });

  it('says where an image is used', async () => {
    const t = await tenant(ctx);
    const image = await uploaded(t, await photo(100, 50));
    await ctx.owner.query(
      `insert into brand_kits (organisation_id, name, kit) values ($1, 'Main', $2)`,
      [t.orgId, JSON.stringify({ logo: { src: image.url } })],
    );
    const usage = (await t.api('GET', `/api/images/${image.id}/usage`)).json<ImageUsage>();
    expect(usage.brandKits.map((k) => k.name)).toEqual(['Main']);
    expect(usage.designs).toEqual([]);
    expect(usage.forms).toEqual([]);
  });
});

// ---- Deleting ------------------------------------------------------------------------

describe('deleting images', () => {
  it('queues the file, and the cleanup job deletes it', async () => {
    const t = await tenant(ctx);
    const image = await uploaded(t, await photo(100, 50));
    expect((await t.api('DELETE', `/api/images/${image.id}`)).statusCode).toBe(204);
    const queued = await ctx.owner.query('select storage_key from storage_deletions');
    expect(queued.rows).toEqual([{ storage_key: keyOf(image) }]);
    expect(existsSync(fileOf(image))).toBe(true);

    expect(await cleanUpStorage(ctx.app.db, store)).toEqual({ deleted: 1, failed: 0 });
    expect(existsSync(fileOf(image))).toBe(false);
    expect((await served(image)).statusCode).toBe(404);
    expect((await ctx.owner.query('select 1 from storage_deletions')).rowCount).toBe(0);
  });

  it('retries a failed deletion later', async () => {
    const t = await tenant(ctx);
    const image = await uploaded(t, await photo(100, 50));
    await t.api('DELETE', `/api/images/${image.id}`);
    const failing: ImageStore = {
      kind: 'disk',
      put: async () => undefined,
      delete: async () => {
        throw new Error('store unavailable');
      },
      publicUrl: (k) => k,
      list: async function* () {},
    };
    expect(await cleanUpStorage(ctx.app.db, failing)).toEqual({ deleted: 0, failed: 1 });
    const { rows } = await ctx.owner.query(
      'select attempts, last_error, next_attempt_at > now() as later from storage_deletions',
    );
    expect(rows).toEqual([{ attempts: 1, last_error: 'store unavailable', later: true }]);
    // Not due yet, so a second run does nothing.
    expect(await cleanUpStorage(ctx.app.db, store)).toEqual({ deleted: 0, failed: 0 });
  });

  it('queues every file when the organisation is deleted', async () => {
    const t = await tenant(ctx);
    const a = await uploaded(t, await photo(100, 50));
    const b = await uploaded(t, await photo(120, 50));
    await ctx.owner.query('delete from organisations where id = $1', [t.orgId]);
    const { rows } = await ctx.owner.query(
      'select storage_key from storage_deletions order by storage_key',
    );
    expect(rows.map((r) => r.storage_key).sort()).toEqual([keyOf(a), keyOf(b)].sort());
  });

  it('keeps the queue out of the app role', async () => {
    const t = await tenant(ctx);
    await uploaded(t, await photo(100, 50));
    await expect(ctx.app.pg.query('select * from storage_deletions')).rejects.toThrow(
      /permission denied/,
    );
    await expect(ctx.app.pg.query(`update images set storage_key = 'ab/x.jpg'`)).rejects.toThrow(
      /permission denied/,
    );
  });
});

// ---- Serving files -------------------------------------------------------------------

describe('serving files', () => {
  it.each([
    '/i/../../etc/passwd',
    '/i/ab/..%2F..%2Fpackage.json',
    '/i/ab/short.jpg',
    '/i/AB/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg',
    '/i/ab/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.svg',
    '/i/ab/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg',
  ])('answers 404 for %s', async (url) => {
    expect((await ctx.app.inject({ method: 'GET', url })).statusCode).toBe(404);
  });
});

// ---- Import from address ---------------------------------------------------------------

describe('importing from an address', () => {
  it('fetches a public https address, pinned to the checked address', async () => {
    const t = await tenant(ctx);
    const seen = remote([
      { status: 200, headers: { 'content-type': 'image/png' }, body: await logo() },
    ]);
    const res = await t.api('POST', '/api/images/import', {
      url: 'https://cdn.example.com/brand/logo-dark.png?v=2',
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().image).toMatchObject({
      name: 'logo dark',
      source: 'import',
      contentType: 'image/png',
    });
    expect(seen[0]).toMatchObject({
      host: 'cdn.example.com',
      servername: 'cdn.example.com',
      port: 443,
      method: 'GET',
      path: '/brand/logo-dark.png?v=2',
      agent: false,
    });
    // The connection goes to the address that was checked, whatever DNS says
    // by then (no rebinding), in both forms Node asks for (AUD-430).
    const pinned = seen[0]!.lookup as unknown as (
      host: string,
      opts: object,
      cb: (...args: unknown[]) => void,
    ) => void;
    const one = await new Promise<unknown[]>((r) => pinned('cdn.example.com', {}, (...a) => r(a)));
    expect(one).toEqual([null, '93.184.215.14', 4]);
    const all = await new Promise<unknown[]>((r) =>
      pinned('cdn.example.com', { all: true }, (...a) => r(a)),
    );
    expect(all).toEqual([null, [{ address: '93.184.215.14', family: 4 }]]);
    expect(seen[0]!.signal).toBeInstanceOf(AbortSignal);
    const { rows } = await ctx.owner.query('select source_url from images');
    expect(rows[0].source_url).toBe('https://cdn.example.com/brand/logo-dark.png?v=2');
  });

  it('follows up to three redirects, each checked again', async () => {
    const t = await tenant(ctx);
    const seen = remote([
      { status: 301, headers: { location: '/moved.png' } },
      { status: 302, headers: { location: 'https://other.example.com/final.png' } },
      { status: 200, body: await logo() },
    ]);
    const res = await t.api('POST', '/api/images/import', { url: 'https://cdn.example.com/a.png' });
    expect(res.statusCode, res.body).toBe(201);
    expect(seen.map((o) => `${o.host}${o.path}`)).toEqual([
      'cdn.example.com/a.png',
      'cdn.example.com/moved.png',
      'other.example.com/final.png',
    ]);
  });

  it.each([
    ['http://cdn.example.com/a.png', 400],
    ['https://127.0.0.1/a.png', 400],
    ['https://10.0.0.5/a.png', 400],
    ['https://[::1]/a.png', 400],
    ['https://169.254.169.254/latest/meta-data', 400],
    ['https://cdn.example.com:8443/a.png', 400],
  ])('refuses %s', async (url, status) => {
    const t = await tenant(ctx);
    const seen = remote([]);
    const res = await t.api('POST', '/api/images/import', { url });
    expect(res.statusCode, res.body).toBe(status);
    expect(seen).toHaveLength(0);
  });

  it('refuses a redirect to a private address', async () => {
    const t = await tenant(ctx);
    const seen = remote([{ status: 302, headers: { location: 'https://192.168.1.1/admin.png' } }]);
    const res = await t.api('POST', '/api/images/import', { url: 'https://cdn.example.com/a.png' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toMatch(/public address/);
    expect(seen).toHaveLength(1);
  });

  it('refuses a name that resolves to a private address', async () => {
    const local = await createTestContext(
      {},
      {
        images: {
          lookup: async () => [
            { address: '93.184.215.14', family: 4 },
            { address: '10.1.2.3', family: 4 },
          ],
        },
      },
    );
    try {
      const t = await tenant(local);
      const seen = remote([]);
      const res = await t.api('POST', '/api/images/import', {
        url: 'https://cdn.example.com/a.png',
      });
      expect(res.statusCode).toBe(400);
      expect(seen).toHaveLength(0);
    } finally {
      await local.close();
    }
  });

  it('stops after three redirects, on errors and on bodies over 10 MB', async () => {
    const t = await tenant(ctx);
    remote(Array.from({ length: 4 }, () => ({ status: 302, headers: { location: '/again' } })));
    expect(
      (await t.api('POST', '/api/images/import', { url: 'https://cdn.example.com/a' })).statusCode,
    ).toBe(422);
    remote([{ status: 404 }]);
    expect(
      (await t.api('POST', '/api/images/import', { url: 'https://cdn.example.com/a' })).statusCode,
    ).toBe(422);
    remote([{ status: 200, headers: { 'content-length': String(11 * 1024 * 1024) } }]);
    expect(
      (await t.api('POST', '/api/images/import', { url: 'https://cdn.example.com/a' })).statusCode,
    ).toBe(413);
    remote([{ status: 200, body: Buffer.alloc(10 * 1024 * 1024 + 1) }]);
    expect(
      (await t.api('POST', '/api/images/import', { url: 'https://cdn.example.com/a' })).statusCode,
    ).toBe(413);
    remote([{ status: 200, body: SVG }]);
    expect(
      (await t.api('POST', '/api/images/import', { url: 'https://cdn.example.com/a.svg' }))
        .statusCode,
    ).toBe(415);
  });
});

// ---- After the independent review (AUD-421 to AUD-435) ---------------------------

describe('reading uploads only when they will be used', () => {
  const tooBig = Buffer.alloc(10 * 1024 * 1024 + 10);

  it('refuses a signed-out or forbidden upload before reading its body', async () => {
    // Over the body limit: a 413 here would mean the body was read first (AUD-421).
    const signedOut = await ctx.app.inject({
      method: 'POST',
      url: '/api/images',
      headers: { origin: ORIGIN, 'content-type': 'image/png' },
      payload: tooBig,
    });
    expect(signedOut.statusCode).toBe(401);
    const { cookie } = await memberWithRole(ctx, 'read_only');
    expect((await upload({ cookie }, tooBig, 'image/png')).statusCode).toBe(403);
  });

  it('answers 503 with Retry-After when every processing place is taken', async () => {
    const busy = await createTestContext({}, { images: { concurrency: 0 } });
    try {
      const t = await tenant(busy);
      const res = await busy.app.inject({
        method: 'POST',
        url: '/api/images',
        headers: { origin: ORIGIN, 'content-type': 'image/png' },
        cookies: { [COOKIE]: t.cookie },
        payload: await logo(),
      });
      expect(res.statusCode).toBe(503);
      expect(res.json().error.code).toBe('BUSY');
      expect(res.headers['retry-after']).toBe('10');
      expect(
        (await t.api('POST', '/api/images/import', { url: 'https://x.example/a.png' })).statusCode,
      ).toBe(503);
    } finally {
      await busy.close();
    }
  });

  it('gives a place back after every request, refused or not', async () => {
    const t = await tenant(ctx);
    // More refusals than there are places (4): each must hand its place back.
    for (let i = 0; i < 6; i += 1) {
      expect((await upload(t, SVG, 'image/svg+xml')).statusCode).toBe(415);
    }
    await uploaded(t, await photo(100, 100));
  });

  it('skips work for a request that has gone', async () => {
    await expect(processImage(await logo(), AbortSignal.abort())).rejects.toMatchObject({
      statusCode: 499,
    });
  });
});

describe('image limits added by the review', () => {
  it('refuses images too tall for an email, and keeps wide ones', async () => {
    const t = await tenant(ctx);
    const strip = await sharp({
      create: { width: 1, height: 20_000, channels: 3, background: '#000' },
    })
      .png()
      .toBuffer();
    const res = await upload(t, strip, 'image/png');
    expect(res.statusCode).toBe(413);
    expect(res.json().error.message).toMatch(/too tall/);
    const banner = await uploaded(
      t,
      await sharp({ create: { width: 20_000, height: 40, channels: 3, background: '#09f' } })
        .png()
        .toBuffer(),
      'image/png',
    );
    expect(banner.width).toBe(1200);
  });

  it('shortens a long file name instead of refusing it', async () => {
    const t = await tenant(ctx);
    const long = `${'holiday-photo-'.repeat(10)}.jpg`;
    expect(long.length).toBeGreaterThan(120);
    const image = await uploaded(t, await photo(100, 100), 'image/jpeg', long);
    expect(image.name.length).toBeLessThanOrEqual(120);
    expect(image.name.startsWith('holiday')).toBe(true);
  });

  it('removes colour profiles and XMP as well as EXIF', async () => {
    const t = await tenant(ctx);
    const tagged = await sharp({
      create: { width: 200, height: 100, channels: 3, background: '#123456' },
    })
      .withIccProfile('p3')
      .withXmp(
        '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>Secret Person</dc:creator></rdf:Description></rdf:RDF></x:xmpmeta>',
      )
      .jpeg()
      .toBuffer();
    expect((await sharp(tagged).metadata()).xmp).toBeDefined();
    const image = await uploaded(t, tagged);
    const stored = (await served(image)).rawPayload;
    const meta = await sharp(stored).metadata();
    expect(meta.icc).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    expect(stored.includes('Secret Person')).toBe(false);
  });

  it('keeps one copy when the same image is uploaded several times at once', async () => {
    const t = await tenant(ctx);
    const before = new Set(storedFiles());
    const body = await photo(640, 360);
    const results = await Promise.all([0, 1, 2, 3].map(() => upload(t, body)));
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 200, 200, 201]);
    const ids = new Set(results.map((r) => r.json().image.id));
    expect(ids.size).toBe(1);
    expect(storedFiles().filter((f) => !before.has(f))).toHaveLength(1);
  });
});

describe('files with and without rows', () => {
  it('never deletes the file of an image that still exists', async () => {
    const t = await tenant(ctx);
    const image = await uploaded(t, await photo(100, 100));
    await ctx.owner.query('insert into storage_deletions (storage_key) values ($1)', [
      keyOf(image),
    ]);
    expect(await cleanUpStorage(ctx.app.db, store)).toEqual({ deleted: 0, failed: 0 });
    expect(existsSync(fileOf(image))).toBe(true);
    const { rows } = await ctx.owner.query('select count(*)::int as n from storage_deletions');
    expect(rows[0].n).toBe(0);
  });

  it('finds day-old files with no row, queues them and the cleanup deletes them', async () => {
    const t = await tenant(ctx);
    const kept = await uploaded(t, await photo(100, 100));
    const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    utimesSync(fileOf(kept), old, old);
    const orphanKey = 'zz/' + 'A'.repeat(32) + '.png';
    const freshKey = 'zz/' + 'B'.repeat(32) + '.png';
    mkdirSync(path.join(store.root, 'zz'), { recursive: true });
    for (const key of [orphanKey, freshKey]) writeFileSync(path.join(store.root, key), 'x');
    const tmp = path.join(store.root, 'zz', 'half-written.tmp');
    writeFileSync(tmp, 'x');
    utimesSync(path.join(store.root, orphanKey), old, old);
    utimesSync(tmp, old, old);

    const outcome = await sweepOrphanFiles(ctx.app.db, store);
    expect(outcome.queued).toBe(1);
    // Twice is the same: a key already queued is not queued again.
    expect((await sweepOrphanFiles(ctx.app.db, store)).queued).toBe(0);
    expect(existsSync(tmp)).toBe(false);

    await cleanUpStorage(ctx.app.db, store);
    expect(existsSync(path.join(store.root, orphanKey))).toBe(false);
    expect(existsSync(path.join(store.root, freshKey))).toBe(true);
    expect(existsSync(fileOf(kept))).toBe(true);
  });

  it('keeps the orphan function to well-formed keys', async () => {
    const app = await ctx.app.db.execute(
      // Not a key: ignored, so the function cannot queue arbitrary paths.
      sqlTag`select app_storage_orphans_queue(array['../../etc/passwd', 'zz/x.png']::text[]) as n`,
    );
    expect(app.rows[0]).toEqual({ n: 0 });
  });
});

describe('import deadline', () => {
  it('stops a server that never answers, and says how long it waited', async () => {
    vi.spyOn(https, 'request').mockImplementation(((options: https.RequestOptions) => {
      const req = Object.assign(new EventEmitter(), { end: () => undefined });
      options.signal?.addEventListener('abort', () => req.emit('error', new Error('aborted')));
      return req;
    }) as never);
    const started = Date.now();
    const result = await fetchImage('https://slow.example.com/a.png', {
      lookup: async () => [{ address: '93.184.215.14', family: 4 }],
      timeoutMs: 2000,
    });
    expect(Date.now() - started).toBeLessThan(4000);
    expect(result).toMatchObject({
      ok: false,
      detail: 'The address did not answer within 2 seconds.',
    });
  });

  it('stops a body that trickles in past the deadline', async () => {
    vi.spyOn(https, 'request').mockImplementation(((
      options: https.RequestOptions,
      callback: (res: unknown) => void,
    ) => {
      const req = Object.assign(new EventEmitter(), {
        end: () => {
          const res = Object.assign(new Readable({ read() {} }), {
            statusCode: 200,
            headers: { 'content-type': 'image/png' },
          });
          const drip = setInterval(() => res.push(Buffer.from('x')), 100);
          options.signal?.addEventListener('abort', () => {
            clearInterval(drip);
            res.destroy(new Error('aborted'));
          });
          callback(res);
        },
      });
      return req;
    }) as never);
    const result = await fetchImage('https://slow.example.com/a.png', {
      lookup: async () => [{ address: '93.184.215.14', family: 4 }],
      timeoutMs: 1000,
    });
    expect(result).toMatchObject({
      ok: false,
      detail: 'The address did not answer within 1 second.',
    });
  });
});
