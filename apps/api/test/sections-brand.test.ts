import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  BRAND_LIMITS,
  SECTION_LIMITS,
  defaultBrandKit,
  starterDocument,
  type BrandKitSummary,
  type DesignDetail,
  type EmailRow,
  type SavedSection,
  type SavedSectionSummary,
} from '@mailora/shared';
import { sql } from 'drizzle-orm';
import { withTenant } from '../src/db/tenant.js';
import { createTestContext, resetDatabase, type TestContext } from './helpers.js';
import { memberWithRole, tenant, type Tenant } from './tenant-helpers.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx.close());
beforeEach(async () => resetDatabase(ctx.owner));

const footer = (): EmailRow => structuredClone(starterDocument().rows[1]!);

async function sections(t: Tenant) {
  const res = await t.api('GET', '/api/sections');
  expect(res.statusCode, res.body).toBe(200);
  return res.json<{ sections: SavedSectionSummary[] }>().sections;
}
async function saveSection(t: Tenant, body: Record<string, unknown>) {
  const res = await t.api('POST', '/api/sections', body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json<{ id: string; version: number }>().id;
}
async function kits(t: Tenant) {
  const res = await t.api('GET', '/api/brand-kits');
  expect(res.statusCode, res.body).toBe(200);
  return res.json<{ brandKits: BrandKitSummary[] }>().brandKits;
}
async function createKit(t: Tenant, body: Record<string, unknown>) {
  const res = await t.api('POST', '/api/brand-kits', body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json<{ id: string }>().id;
}
const acme = () => ({
  ...defaultBrandKit(),
  colours: { ...defaultBrandKit().colours, primary: '#E8590C', link: '#e8590c' },
  button: { backgroundColor: '#e8590c', textColor: '#ffffff', borderRadius: 20, fontWeight: 700 },
  fonts: { body: 'verdana', heading: 'georgia' },
});

describe('saved sections', () => {
  it('saves a row as version 1 without its link; lists it without the row (AUD-126) and returns the row by id', async () => {
    const t = await tenant(ctx);
    const row = { ...footer(), savedSection: { id: crypto.randomUUID(), version: 9 } };
    const id = await saveSection(t, { name: ' Standard footer ', category: 'footer', row });
    const [s] = await sections(t);
    expect(s).toMatchObject({
      id,
      name: 'Standard footer',
      category: 'footer',
      version: 1,
      updatedBy: { id: t.userId, name: 'Alice' },
    });
    expect(s).not.toHaveProperty('row');
    const one = await t.api('GET', `/api/sections/${id}`);
    expect(one.statusCode).toBe(200);
    const { section } = one.json<{ section: SavedSection }>();
    expect(section).toMatchObject({ id, version: 1, name: 'Standard footer' });
    expect(section.row).not.toHaveProperty('savedSection');
    expect(section.row.columns[0]!.blocks[0]!.type).toBe('text');
    // Another organisation's section is not found.
    const other = await tenant(ctx, 'Bob');
    expect((await other.api('GET', `/api/sections/${id}`)).statusCode).toBe(404);
  });

  it('publishes new versions only from the latest one', async () => {
    const t = await tenant(ctx);
    const id = await saveSection(t, { name: 'Footer', category: 'footer', row: footer() });
    const changed = footer();
    changed.backgroundColor = '#eeeeee';
    const v2 = await t.api('POST', `/api/sections/${id}/versions`, { basedOn: 1, row: changed });
    expect(v2.statusCode, v2.body).toBe(201);
    expect(v2.json().version).toBe(2);
    expect((await sections(t))[0]).toMatchObject({ version: 2 });
    expect(
      (await t.api('GET', `/api/sections/${id}`)).json<{ section: SavedSection }>().section,
    ).toMatchObject({ version: 2, row: { backgroundColor: '#eeeeee' } });

    // A copy made from version 1 cannot overwrite version 2.
    const stale = await t.api('POST', `/api/sections/${id}/versions`, {
      basedOn: 1,
      row: footer(),
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('SECTION_VERSION_CONFLICT');
    expect(stale.json().error.message).toContain('v2');

    // Simultaneous publishes from the same version: exactly one wins.
    const results = await Promise.all(
      [1, 2, 3, 4].map(() =>
        t.api('POST', `/api/sections/${id}/versions`, { basedOn: 2, row: footer() }),
      ),
    );
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409, 409, 409]);
    expect((await sections(t))[0]!.version).toBe(3);
  });

  it('keeps only the newest versions', async () => {
    const t = await tenant(ctx);
    const id = await saveSection(t, { name: 'Footer', category: 'footer', row: footer() });
    for (let v = 1; v <= SECTION_LIMITS.versionsKept + 1; v++) {
      const res = await t.api('POST', `/api/sections/${id}/versions`, {
        basedOn: v,
        row: footer(),
      });
      expect(res.statusCode, res.body).toBe(201);
    }
    const kept = await ctx.owner.query<{ min: number; n: string }>(
      'select min(version) as min, count(*) as n from email_section_versions where section_id = $1',
      [id],
    );
    expect(kept.rows[0]).toEqual({ min: 3, n: String(SECTION_LIMITS.versionsKept) });
    expect((await sections(t))[0]!.version).toBe(SECTION_LIMITS.versionsKept + 2);
  });

  it('renames, deletes and audits; validates input', async () => {
    const t = await tenant(ctx);
    const id = await saveSection(t, { name: 'Footer', row: footer() });
    expect((await sections(t))[0]!.category).toBe('other');
    const renamed = await t.api('PATCH', `/api/sections/${id}`, {
      name: 'Legal footer',
      category: 'footer',
    });
    expect(renamed.statusCode, renamed.body).toBe(204);
    expect((await sections(t))[0]).toMatchObject({ name: 'Legal footer', category: 'footer' });
    expect((await t.api('PATCH', `/api/sections/${id}`, {})).statusCode).toBe(400);
    expect((await t.api('DELETE', `/api/sections/${id}`)).statusCode).toBe(204);
    expect(await sections(t)).toEqual([]);

    const audit = await ctx.owner.query<{ action: string }>(
      `select action from audit_logs where organisation_id = $1 and action like 'section.%' order by created_at`,
      [t.orgId],
    );
    expect(audit.rows.map((r) => r.action)).toEqual([
      'section.created',
      'section.renamed',
      'section.deleted',
    ]);

    const unsafe = footer();
    (unsafe.columns[0]!.blocks[0] as { content: unknown }).content = [
      { type: 'paragraph', children: [{ text: 'x', href: 'javascript:alert(1)' }] },
    ];
    const bad = await t.api('POST', '/api/sections', { name: 'Bad', row: unsafe });
    expect(bad.statusCode).toBe(400);
    expect(JSON.stringify(bad.json().error.fieldErrors)).toContain('row.columns.0.blocks.0');

    const huge = footer();
    huge.columns[0]!.blocks = Array.from({ length: 3 }, (_, i) => ({
      id: `h${i}`,
      type: 'html' as const,
      html: 'x'.repeat(19_000),
      padding: { top: 0, right: 0, bottom: 0, left: 0 },
    }));
    const tooBig = await t.api('POST', '/api/sections', { name: 'Huge', row: huge });
    expect(tooBig.statusCode).toBe(400);
    expect(tooBig.body).toContain('too large');
  });

  it('enforces the per-organisation limit', async () => {
    const t = await tenant(ctx);
    const id = await saveSection(t, { name: 'S', row: footer() });
    await ctx.owner.query(
      `insert into email_sections (organisation_id, name, category)
       select organisation_id, 'Bulk ' || n, 'other' from email_sections, generate_series(2, $2) n
       where id = $1`,
      [id, SECTION_LIMITS.sections],
    );
    const res = await t.api('POST', '/api/sections', { name: 'One more', row: footer() });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('LIMIT_REACHED');
  });

  it("never shows or changes another organisation's sections", async () => {
    const a = await tenant(ctx, 'Alice');
    const b = await tenant(ctx, 'Bob');
    const id = await saveSection(a, { name: 'Footer', row: footer() });
    expect(await sections(b)).toEqual([]);
    expect((await b.api('PATCH', `/api/sections/${id}`, { name: 'Mine' })).statusCode).toBe(404);
    expect(
      (await b.api('POST', `/api/sections/${id}/versions`, { basedOn: 1, row: footer() }))
        .statusCode,
    ).toBe(404);
    expect((await b.api('DELETE', `/api/sections/${id}`)).statusCode).toBe(404);
    const seen = await withTenant(
      ctx.database.db,
      { organisationId: b.orgId, userId: b.userId },
      (tx) =>
        tx.execute(
          sql`select id from email_section_versions union all select id from email_sections`,
        ),
    );
    expect(seen.rows).toEqual([]);
    expect((await sections(a))[0]!.name).toBe('Footer');
  });

  it('lets read-only members use sections but not change them', async () => {
    const { owner, api } = await memberWithRole(ctx, 'read_only');
    const id = await saveSection(owner, { name: 'Footer', row: footer() });
    expect((await api('GET', '/api/sections')).statusCode).toBe(200);
    expect((await api('POST', '/api/sections', { name: 'x', row: footer() })).statusCode).toBe(403);
    expect((await api('PATCH', `/api/sections/${id}`, { name: 'x' })).statusCode).toBe(403);
    expect(
      (await api('POST', `/api/sections/${id}/versions`, { basedOn: 1, row: footer() })).statusCode,
    ).toBe(403);
    expect((await api('DELETE', `/api/sections/${id}`)).statusCode).toBe(403);
  });
});

describe('brand kits', () => {
  it('makes the first kit the default and keeps exactly one default', async () => {
    const t = await tenant(ctx);
    const first = await createKit(t, { name: 'Main', kit: defaultBrandKit() });
    const second = await createKit(t, { name: 'Acme', kit: acme() });
    expect((await kits(t)).map((k) => [k.name, k.isDefault])).toEqual([
      ['Acme', false],
      ['Main', true],
    ]);
    const swap = await t.api('PATCH', `/api/brand-kits/${second}`, { isDefault: true });
    expect(swap.statusCode, swap.body).toBe(204);
    expect((await kits(t)).find((k) => k.isDefault)!.id).toBe(second);

    // Simultaneous "make default" requests never break the one-default rule.
    const third = await createKit(t, { name: 'Third', kit: defaultBrandKit(), isDefault: true });
    const results = await Promise.all(
      [first, second, third, first].map((id) =>
        t.api('PATCH', `/api/brand-kits/${id}`, { isDefault: true }),
      ),
    );
    expect(results.map((r) => r.statusCode)).toEqual([204, 204, 204, 204]);
    expect((await kits(t)).filter((k) => k.isDefault)).toHaveLength(1);
    // Colours are stored lower-case, like everywhere else.
    expect((await kits(t)).find((k) => k.name === 'Acme')!.kit.colours.primary).toBe('#e8590c');
  });

  it('hands the default on when the default kit is deleted, and lists unreadable kits apart (AUD-131)', async () => {
    const t = await tenant(ctx);
    const main = await createKit(t, { name: 'Main', kit: defaultBrandKit() });
    const older = await createKit(t, { name: 'Older', kit: acme() });
    const newer = await createKit(t, { name: 'Newer', kit: acme() });
    await ctx.owner.query(
      `update brand_kits set updated_at = now() - make_interval(days => case id when $1::uuid then 2 else 1 end)
       where id in ($1, $2)`,
      [older, newer],
    );
    expect((await t.api('DELETE', `/api/brand-kits/${main}`)).statusCode).toBe(204);
    expect((await kits(t)).find((k) => k.isDefault)!.id).toBe(newer);
    // Deleting a kit that is not the default leaves the default alone.
    expect((await t.api('DELETE', `/api/brand-kits/${older}`)).statusCode).toBe(204);
    expect((await kits(t)).find((k) => k.isDefault)!.id).toBe(newer);

    // A kit stored in a shape this release cannot read: listed apart, deletable.
    await ctx.owner.query(`update brand_kits set kit = '{"future": true}' where id = $1`, [newer]);
    const list = (await t.api('GET', '/api/brand-kits')).json<{
      brandKits: BrandKitSummary[];
      unreadable: Array<{ id: string; name: string }>;
    }>();
    expect(list.brandKits).toEqual([]);
    expect(list.unreadable).toEqual([{ id: newer, name: 'Newer' }]);
    expect((await t.api('DELETE', `/api/brand-kits/${newer}`)).statusCode).toBe(204);
    expect((await t.api('GET', '/api/brand-kits')).json()).toEqual({
      brandKits: [],
      unreadable: [],
    });
  });

  it('never hands the default to a kit it cannot read (AUD-131 review)', async () => {
    const t = await tenant(ctx);
    const main = await createKit(t, { name: 'Main', kit: defaultBrandKit() });
    const readable = await createKit(t, { name: 'Readable', kit: acme() });
    const broken = await createKit(t, { name: 'Broken', kit: acme() });
    // The unreadable kit is the most recently changed.
    await ctx.owner.query(
      `update brand_kits set kit = '{"future": true}', updated_at = now() + interval '1 hour' where id = $1`,
      [broken],
    );
    expect((await t.api('DELETE', `/api/brand-kits/${main}`)).statusCode).toBe(204);
    expect((await kits(t)).find((k) => k.isDefault)?.id).toBe(readable);
    // With only unreadable kits left, there is no default.
    expect((await t.api('DELETE', `/api/brand-kits/${readable}`)).statusCode).toBe(204);
    const { rows } = await ctx.owner.query<{ n: number }>(
      'select count(*)::int as n from brand_kits where organisation_id = $1 and is_default',
      [t.orgId],
    );
    expect(rows[0]!.n).toBe(0);
  });

  it('applies the default kit to new designs', async () => {
    const t = await tenant(ctx);
    const id = await createKit(t, { name: 'Acme', kit: acme() });
    const res = await t.api('POST', '/api/designs', { name: 'Branded' });
    const design = (await t.api('GET', `/api/designs/${res.json().id}`)).json<DesignDetail>();
    expect(design.document.settings).toMatchObject({
      brandKitId: id,
      fontFamily: 'verdana',
      headingFontFamily: 'georgia',
      linkColor: '#e8590c',
    });
    const button = design.document.rows[0]!.columns[0]!.blocks.find((b) => b.type === 'button');
    expect(button).toMatchObject({ backgroundColor: '#e8590c', borderRadius: 20, fontWeight: 700 });

    // A design created with its own document is left as given.
    const own = await t.api('POST', '/api/designs', { name: 'Own', document: starterDocument() });
    const plain = (await t.api('GET', `/api/designs/${own.json().id}`)).json<DesignDetail>();
    expect(plain.document).toEqual(starterDocument());
  });

  it('validates kits and audits changes', async () => {
    const t = await tenant(ctx);
    const bad = await t.api('POST', '/api/brand-kits', {
      name: 'Bad',
      kit: {
        ...defaultBrandKit(),
        colours: { ...defaultBrandKit().colours, primary: 'orange' },
        logo: { src: 'javascript:alert(1)', alt: 'Logo', width: 120 },
      },
    });
    expect(bad.statusCode).toBe(400);
    const fields = JSON.stringify(bad.json().error.fieldErrors);
    expect(fields).toContain('kit.colours.primary');
    expect(fields).toContain('kit.logo.src');

    const id = await createKit(t, { name: 'Main', kit: defaultBrandKit() });
    await t.api('PATCH', `/api/brand-kits/${id}`, { name: 'Renamed', kit: acme() });
    expect((await kits(t))[0]).toMatchObject({
      name: 'Renamed',
      kit: { button: { borderRadius: 20 } },
    });
    expect((await t.api('PATCH', `/api/brand-kits/${id}`, { isDefault: false })).statusCode).toBe(
      400,
    );
    expect((await t.api('DELETE', `/api/brand-kits/${id}`)).statusCode).toBe(204);
    const audit = await ctx.owner.query<{ action: string; metadata: Record<string, unknown> }>(
      `select action, metadata from audit_logs where organisation_id = $1 and action like 'brand_kit.%' order by created_at`,
      [t.orgId],
    );
    expect(audit.rows).toEqual([
      { action: 'brand_kit.created', metadata: { name: 'Main', isDefault: true } },
      {
        action: 'brand_kit.updated',
        metadata: { changed: ['name', 'kit'], from: 'Main', to: 'Renamed' },
      },
      { action: 'brand_kit.deleted', metadata: { name: 'Renamed' } },
    ]);
  });

  it('enforces the per-organisation limit', async () => {
    const t = await tenant(ctx);
    const id = await createKit(t, { name: 'K', kit: defaultBrandKit() });
    await ctx.owner.query(
      `insert into brand_kits (organisation_id, name, kit)
       select organisation_id, 'Bulk ' || n, kit from brand_kits, generate_series(2, $2) n where id = $1`,
      [id, BRAND_LIMITS.kits],
    );
    const res = await t.api('POST', '/api/brand-kits', { name: 'More', kit: defaultBrandKit() });
    expect(res.statusCode).toBe(409);
  });

  it("never shows or changes another organisation's kits, nor applies them", async () => {
    const a = await tenant(ctx, 'Alice');
    const b = await tenant(ctx, 'Bob');
    const id = await createKit(a, { name: 'Acme', kit: acme() });
    expect(await kits(b)).toEqual([]);
    expect((await b.api('PATCH', `/api/brand-kits/${id}`, { name: 'Mine' })).statusCode).toBe(404);
    expect((await b.api('DELETE', `/api/brand-kits/${id}`)).statusCode).toBe(404);
    const res = await b.api('POST', '/api/designs', { name: 'Bob design' });
    const design = (await b.api('GET', `/api/designs/${res.json().id}`)).json<DesignDetail>();
    expect(design.document).toEqual(starterDocument());
  });

  it('lets read-only members see kits but not change them', async () => {
    const { owner, api } = await memberWithRole(ctx, 'read_only');
    const id = await createKit(owner, { name: 'Main', kit: defaultBrandKit() });
    expect((await api('GET', '/api/brand-kits')).statusCode).toBe(200);
    expect(
      (await api('POST', '/api/brand-kits', { name: 'x', kit: defaultBrandKit() })).statusCode,
    ).toBe(403);
    expect((await api('PATCH', `/api/brand-kits/${id}`, { name: 'x' })).statusCode).toBe(403);
    expect((await api('DELETE', `/api/brand-kits/${id}`)).statusCode).toBe(403);
  });
});
