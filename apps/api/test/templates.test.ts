import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  DESIGN_LIMITS,
  TEMPLATE_CATEGORIES,
  emailDocumentSchema,
  knownMergeTags,
  lintEmailDocument,
  starterDocument,
  type DesignDetail,
  type DesignSummary,
  type DesignVersionDetail,
  type DesignVersionSummary,
  type EmailPreview,
  type LibraryTemplate,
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

async function create(t: Tenant, body: Record<string, unknown>) {
  const res = await t.api('POST', '/api/designs', body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json<{ id: string }>().id;
}
async function detail(t: Tenant, id: string) {
  const res = await t.api('GET', `/api/designs/${id}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json<DesignDetail>();
}
async function versions(t: Tenant, id: string) {
  const res = await t.api('GET', `/api/designs/${id}/versions`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json<{ versions: DesignVersionSummary[] }>().versions;
}
/** Make the newest snapshots look older than the snapshot interval. */
async function age(id: string, minutes = 11) {
  await ctx.owner.query(
    `update email_design_versions set created_at = created_at - make_interval(mins => $2) where design_id = $1`,
    [id, minutes],
  );
}
const edited = (preheader: string) => {
  const doc = starterDocument();
  doc.settings.preheader = preheader;
  return doc;
};

describe('built-in template library', () => {
  it('has one valid, renderable template per category, with only fill-in checks', async () => {
    const t = await tenant(ctx);
    const res = await t.api('GET', '/api/templates/library');
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('private, max-age=3600');
    const { templates } = res.json<{ templates: LibraryTemplate[] }>();
    expect(templates.map((x) => x.category).sort()).toEqual(
      Object.keys(TEMPLATE_CATEGORIES).sort(),
    );
    expect(new Set(templates.map((x) => x.key)).size).toBe(templates.length);

    for (const template of templates) {
      expect(emailDocumentSchema.safeParse(template.document).success, template.key).toBe(true);
      const issues = lintEmailDocument(template.document, { mergeTags: knownMergeTags([]) });
      // Only the organisation's own images and links are left to fill in.
      const codes = new Set(issues.map((i) => i.code));
      for (const code of codes) {
        expect(['IMAGE_MISSING', 'LINK_MISSING'], `${template.key}: ${code}`).toContain(code);
      }
      const preview = await t.api('POST', '/api/email/preview', { document: template.document });
      expect(preview.statusCode, `${template.key}: ${preview.body}`).toBe(200);
      const body = preview.json<EmailPreview>();
      expect(body.html).toContain('<!doctype html>');
      expect(body.sizeBytes).toBeLessThan(102 * 1024);
    }
  });

  it('requires a session', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/templates/library' });
    expect(res.statusCode).toBe(401);
  });
});

describe('saved templates', () => {
  it('keeps templates and designs apart, with categories only on templates', async () => {
    const t = await tenant(ctx);
    const designId = await create(t, { name: 'An email', category: 'newsletter' });
    const templateId = await create(t, {
      name: 'House newsletter',
      kind: 'template',
      category: 'newsletter',
      description: 'Our monthly layout',
    });
    expect(await detail(t, designId)).toMatchObject({ kind: 'design', category: null });
    expect(await detail(t, templateId)).toMatchObject({
      kind: 'template',
      category: 'newsletter',
      description: 'Our monthly layout',
    });

    const designs = (await t.api('GET', '/api/designs')).json<{ designs: DesignSummary[] }>();
    expect(designs.designs.map((d) => d.id)).toEqual([designId]);
    const templates = (await t.api('GET', '/api/designs?kind=template')).json<{
      designs: DesignSummary[];
    }>();
    expect(templates.designs.map((d) => d.id)).toEqual([templateId]);

    // Editing a template's category; a design's stays empty.
    const saved = await t.api('PUT', `/api/designs/${templateId}`, {
      revision: 1,
      category: 'promotion',
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect((await detail(t, templateId)).category).toBe('promotion');
    await t.api('PUT', `/api/designs/${designId}`, { revision: 1, category: 'promotion' });
    expect((await detail(t, designId)).category).toBeNull();

    expect((await t.api('GET', '/api/designs?kind=nope')).statusCode).toBe(400);
    expect(
      (await t.api('POST', '/api/designs', { name: 'x', kind: 'template', category: 'nope' }))
        .statusCode,
    ).toBe(400);
  });

  it('saves descriptions with line breaks as one line', async () => {
    const t = await tenant(ctx);
    const id = await create(t, { name: 'Promo', kind: 'template', category: 'promotion' });
    const res = await t.api('PUT', `/api/designs/${id}`, {
      revision: 1,
      description: 'Two lines\nand a tab\there ',
    });
    expect(res.statusCode, res.body).toBe(200);
    expect((await detail(t, id)).description).toBe('Two lines and a tab here');
    const bad = await t.api('PUT', `/api/designs/${id}`, { revision: 2, description: 'a\u0007b' });
    expect(bad.statusCode).toBe(400);
  });

  it('makes designs from templates and templates from designs', async () => {
    const t = await tenant(ctx);
    const templateId = await create(t, {
      name: 'Promo layout',
      kind: 'template',
      category: 'promotion',
      document: edited('From the template'),
    });
    const used = await t.api('POST', `/api/designs/${templateId}/duplicate`, {
      kind: 'design',
      name: 'Spring promo',
    });
    expect(used.statusCode, used.body).toBe(201);
    const design = await detail(t, used.json().id);
    expect(design).toMatchObject({ kind: 'design', name: 'Spring promo', category: null });
    expect(design.document.settings.preheader).toBe('From the template');

    const saved = await t.api('POST', `/api/designs/${design.id}/duplicate`, {
      kind: 'template',
      category: 'seasonal',
    });
    expect(saved.statusCode, saved.body).toBe(201);
    // Changing kind keeps the name; copying within a kind adds "(copy)".
    expect(await detail(t, saved.json().id)).toMatchObject({
      kind: 'template',
      name: 'Spring promo',
      category: 'seasonal',
    });
    const copy = await t.api('POST', `/api/designs/${templateId}/duplicate`, {});
    expect(await detail(t, copy.json().id)).toMatchObject({
      kind: 'template',
      name: 'Promo layout (copy)',
      category: 'promotion',
    });
  });

  it('limits templates separately from designs', async () => {
    const t = await tenant(ctx);
    const id = await create(t, { name: 'T', kind: 'template' });
    await ctx.owner.query(
      `insert into email_designs (organisation_id, kind, name, document)
       select organisation_id, 'template', 'Bulk ' || n, document
       from email_designs, generate_series(2, $2) n where id = $1`,
      [id, DESIGN_LIMITS.templates],
    );
    const refused = await t.api('POST', '/api/designs', { name: 'One more', kind: 'template' });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.message).toContain('templates');
    expect((await t.api('POST', `/api/designs/${id}/duplicate`, {})).statusCode).toBe(409);
    // Designs still have room.
    const email = await create(t, { name: 'An email' });
    // And a full set of designs does not use up the room for templates.
    await ctx.owner.query(
      `insert into email_designs (organisation_id, kind, name, document)
       select organisation_id, 'design', 'Bulk ' || n, document
       from email_designs, generate_series(2, $2) n where id = $1`,
      [email, DESIGN_LIMITS.designs],
    );
    expect((await t.api('POST', '/api/designs', { name: 'Email 501' })).statusCode).toBe(409);
    expect((await t.api('DELETE', `/api/designs/${id}`)).statusCode).toBe(204);
    await create(t, { name: 'Template 200', kind: 'template' });
  });
});

describe('design version history', () => {
  it('snapshots on create and then at most once per interval while saving', async () => {
    const t = await tenant(ctx);
    const id = await create(t, { name: 'Welcome' });
    expect(await versions(t, id)).toMatchObject([{ kind: 'auto', revision: 1, label: null }]);

    await t.api('PUT', `/api/designs/${id}`, { revision: 1, document: edited('a') });
    await t.api('PUT', `/api/designs/${id}`, { revision: 2, document: edited('b') });
    expect(await versions(t, id)).toHaveLength(1);

    await age(id);
    await t.api('PUT', `/api/designs/${id}`, { revision: 3, document: edited('c') });
    // A rename alone never snapshots.
    await age(id);
    await t.api('PUT', `/api/designs/${id}`, { revision: 4, name: 'Renamed' });
    const list = await versions(t, id);
    expect(list.map((v) => v.revision)).toEqual([4, 1]);
    const latest = await t.api('GET', `/api/designs/${id}/versions/${list[0]!.id}`);
    expect(latest.json<DesignVersionDetail>().document.settings.preheader).toBe('c');
    expect(latest.json<DesignVersionDetail>().createdBy).toEqual({ id: t.userId, name: 'Alice' });
  });

  it('prunes old automatic snapshots but never named versions', async () => {
    const t = await tenant(ctx);
    const id = await create(t, { name: 'Welcome' });
    await t.api('POST', `/api/designs/${id}/versions`, { label: 'Approved by legal' });
    await ctx.owner.query(
      `insert into email_design_versions (organisation_id, design_id, kind, revision, document, created_at)
       select organisation_id, design_id, 'auto', 1, document, now() - make_interval(hours => n)
       from email_design_versions, generate_series(1, 30) n
       where design_id = $1 and kind = 'auto'`,
      [id],
    );
    await age(id);
    await t.api('PUT', `/api/designs/${id}`, { revision: 1, document: edited('new') });
    const list = await versions(t, id);
    expect(list.filter((v) => v.kind === 'auto')).toHaveLength(DESIGN_LIMITS.autoVersions);
    expect(list.filter((v) => v.kind === 'named').map((v) => v.label)).toEqual([
      'Approved by legal',
    ]);
    expect(list[0]!.revision).toBe(2); // the newest snapshot survived
  });

  it('skips unchanged snapshots and keeps the newest pre-restore snapshot', async () => {
    const t = await tenant(ctx);
    const id = await create(t, { name: 'Welcome', document: edited('a') });
    // Same document saved again after the interval: nothing new to keep.
    await age(id);
    await t.api('PUT', `/api/designs/${id}`, { revision: 1, document: edited('a') });
    expect(await versions(t, id)).toHaveLength(1);

    await age(id);
    await t.api('PUT', `/api/designs/${id}`, { revision: 2, document: edited('b') });
    const first = (await versions(t, id)).at(-1)!;
    const restored = await t.api('POST', `/api/designs/${id}/versions/${first.id}/restore`, {
      revision: 3,
    });
    expect(restored.statusCode, restored.body).toBe(200);
    const restoreSnapshot = (await versions(t, id)).find((v) => v.kind === 'restore')!;

    // Many newer automatic snapshots: the pre-restore one still survives pruning.
    await ctx.owner.query(
      `insert into email_design_versions (organisation_id, design_id, kind, revision, document, created_at)
       select organisation_id, design_id, 'auto', 4, document, now() + make_interval(secs => n)
       from email_design_versions, generate_series(1, 30) n
       where id = $1`,
      [restoreSnapshot.id],
    );
    await age(id, 60);
    await t.api('PUT', `/api/designs/${id}`, { revision: 4, document: edited('c') });
    const list = await versions(t, id);
    expect(list.filter((v) => v.kind === 'auto')).toHaveLength(DESIGN_LIMITS.autoVersions);
    expect(list.filter((v) => v.kind === 'restore').map((v) => v.id)).toEqual([restoreSnapshot.id]);
  });

  it('names versions within a limit and deletes only named ones', async () => {
    const t = await tenant(ctx);
    const id = await create(t, { name: 'Welcome' });
    await t.api('PUT', `/api/designs/${id}`, { revision: 1, document: edited('v2') });
    const named = await t.api('POST', `/api/designs/${id}/versions`, { label: ' Final draft ' });
    expect(named.statusCode, named.body).toBe(201);
    const version = (await versions(t, id)).find((v) => v.kind === 'named')!;
    expect(version).toMatchObject({ label: 'Final draft', revision: 2 });
    expect((await t.api('POST', `/api/designs/${id}/versions`, { label: '' })).statusCode).toBe(
      400,
    );

    await ctx.owner.query(
      `insert into email_design_versions (organisation_id, design_id, kind, label, revision, document)
       select organisation_id, design_id, 'named', 'Bulk ' || n, revision, document
       from email_design_versions, generate_series(2, $2) n where id = $1`,
      [version.id, DESIGN_LIMITS.namedVersions],
    );
    const refused = await t.api('POST', `/api/designs/${id}/versions`, { label: 'One more' });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.code).toBe('LIMIT_REACHED');

    const auto = (await versions(t, id)).find((v) => v.kind === 'auto')!;
    expect((await t.api('DELETE', `/api/designs/${id}/versions/${auto.id}`)).statusCode).toBe(404);
    expect((await t.api('DELETE', `/api/designs/${id}/versions/${version.id}`)).statusCode).toBe(
      204,
    );
    const audit = await ctx.owner.query<{ action: string }>(
      `select action from audit_logs where organisation_id = $1 and action like 'design.version%' order by created_at`,
      [t.orgId],
    );
    expect(audit.rows.map((r) => r.action)).toEqual([
      'design.version_named',
      'design.version_deleted',
    ]);
  });

  it('restores a version after snapshotting the current one, with revision checks', async () => {
    const t = await tenant(ctx);
    const id = await create(t, { name: 'Welcome', document: edited('original') });
    const original = (await versions(t, id))[0]!;
    await t.api('PUT', `/api/designs/${id}`, { revision: 1, document: edited('changed') });

    const stale = await t.api('POST', `/api/designs/${id}/versions/${original.id}/restore`, {
      revision: 1,
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('REVISION_CONFLICT');

    const restored = await t.api('POST', `/api/designs/${id}/versions/${original.id}/restore`, {
      revision: 2,
    });
    expect(restored.statusCode, restored.body).toBe(200);
    expect(restored.json().revision).toBe(3);
    const d = await detail(t, id);
    expect(d.document.settings.preheader).toBe('original');
    expect(d.revision).toBe(3);

    // The state before the restore is kept, so the restore can be undone.
    const list = await versions(t, id);
    expect(list[0]).toMatchObject({ kind: 'restore', revision: 2 });
    const before = await t.api('GET', `/api/designs/${id}/versions/${list[0]!.id}`);
    expect(before.json<DesignVersionDetail>().document.settings.preheader).toBe('changed');

    // A version can only be restored into its own design.
    const other = await create(t, { name: 'Other' });
    expect(
      (
        await t.api('POST', `/api/designs/${other}/versions/${original.id}/restore`, {
          revision: 1,
        })
      ).statusCode,
    ).toBe(404);
    const audit = await ctx.owner.query<{ metadata: Record<string, unknown> }>(
      `select metadata from audit_logs where organisation_id = $1 and action = 'design.restored'`,
      [t.orgId],
    );
    expect(audit.rows).toEqual([
      { metadata: { versionId: original.id, fromRevision: 1, newRevision: 3 } },
    ]);
  });

  it('keeps versions inside the organisation and makes snapshots immutable', async () => {
    const a = await tenant(ctx, 'Alice');
    const b = await tenant(ctx, 'Bob');
    const id = await create(a, { name: 'Welcome' });
    const [v] = await versions(a, id);
    expect((await b.api('GET', `/api/designs/${id}/versions`)).statusCode).toBe(404);
    expect((await b.api('GET', `/api/designs/${id}/versions/${v!.id}`)).statusCode).toBe(404);
    expect(
      (await b.api('POST', `/api/designs/${id}/versions/${v!.id}/restore`, { revision: 1 }))
        .statusCode,
    ).toBe(404);
    expect((await b.api('POST', `/api/designs/${id}/versions`, { label: 'x' })).statusCode).toBe(
      404,
    );

    const seen = await withTenant(
      ctx.database.db,
      { organisationId: b.orgId, userId: b.userId },
      (tx) => tx.execute(sql`select id from email_design_versions`),
    );
    expect(seen.rows).toEqual([]);
    // No UPDATE policy: even the owning organisation cannot rewrite history.
    const updated = await withTenant(
      ctx.database.db,
      { organisationId: a.orgId, userId: a.userId },
      (tx) => tx.execute(sql`update email_design_versions set label = 'x' returning id`),
    );
    expect(updated.rows).toEqual([]);
  });

  it('lets read-only members view history but not change it', async () => {
    const { owner, api } = await memberWithRole(ctx, 'read_only');
    const id = await create(owner, { name: 'Welcome' });
    const [v] = await versions(owner, id);
    expect((await api('GET', `/api/designs/${id}/versions`)).statusCode).toBe(200);
    expect((await api('GET', `/api/designs/${id}/versions/${v!.id}`)).statusCode).toBe(200);
    expect((await api('POST', `/api/designs/${id}/versions`, { label: 'x' })).statusCode).toBe(403);
    expect(
      (await api('POST', `/api/designs/${id}/versions/${v!.id}/restore`, { revision: 1 }))
        .statusCode,
    ).toBe(403);
  });
});
