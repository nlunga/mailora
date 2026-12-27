import { describe, expect, it } from 'vitest';
import { emailDocumentSchema, starterDocument } from '@mailora/shared';
import { applyDrop, insertionTarget, type DropResult } from './drop';
import { blockById, findBlock, replaceWithSavedSection } from './model';

const doc = starterDocument();
const col = doc.rows[0]!.columns[0]!.id;

function ok(r: DropResult) {
  if ('refused' in r) throw new Error(r.refused);
  expect(emailDocumentSchema.safeParse(r.doc).success).toBe(true);
  return r;
}

describe('applyDrop', () => {
  it('adds a new block into a column and selects it', () => {
    const r = ok(
      applyDrop(
        doc,
        { kind: 'new-block', blockType: 'image' },
        { kind: 'column', columnId: col, index: 1 },
      ),
    );
    expect(r.select).toMatchObject({ kind: 'block' });
    const id = (r.select as { id: string }).id;
    expect(findBlock(r.doc, id)).toEqual({ row: 0, column: 0, index: 1 });
    expect(blockById(r.doc, id)!.type).toBe('image');
  });

  it('wraps a block dropped between rows in a new row', () => {
    const r = ok(
      applyDrop(doc, { kind: 'new-block', blockType: 'button' }, { kind: 'rows', index: 0 }),
    );
    expect(r.doc.rows).toHaveLength(3);
    expect(r.doc.rows[0]!.columns[0]!.blocks[0]!.type).toBe('button');
    const moved = ok(applyDrop(doc, { kind: 'block', id: 'button-1' }, { kind: 'rows', index: 2 }));
    expect(moved.doc.rows[2]!.columns[0]!.blocks.map((b) => b.id)).toEqual(['button-1']);
    expect(moved.doc.rows[0]!.columns[0]!.blocks.map((b) => b.id)).toEqual(['heading-1', 'text-1']);
  });

  it('moves rows, and adds sections and layouts between rows', () => {
    const moved = ok(applyDrop(doc, { kind: 'row', id: 'row-footer' }, { kind: 'rows', index: 0 }));
    expect(moved.doc.rows.map((r) => r.id)).toEqual(['row-footer', 'row-header']);
    const section = ok(
      applyDrop(doc, { kind: 'section', key: 'products' }, { kind: 'rows', index: 1 }),
    );
    expect(section.doc.rows[1]!.columns).toHaveLength(3);
    expect(section.select).toEqual({ kind: 'row', id: section.doc.rows[1]!.id });
    // A section dropped onto a column goes after that column's row.
    const layout = ok(
      applyDrop(
        doc,
        { kind: 'layout', widths: [33, 67] },
        { kind: 'column', columnId: col, index: 0 },
      ),
    );
    expect(layout.doc.rows[1]!.columns.map((c) => c.width)).toEqual([33, 67]);
  });

  it('refuses drops past the limits', () => {
    const full = {
      ...doc,
      rows: Array.from({ length: 100 }, (_, i) => ({
        ...doc.rows[1]!,
        id: `r${i}`,
        columns: [{ ...doc.rows[1]!.columns[0]!, id: `c${i}`, blocks: [] }],
      })),
    };
    expect(applyDrop(full, { kind: 'section', key: 'cta' }, { kind: 'rows', index: 0 })).toEqual({
      refused: 'An email can have at most 100 sections.',
    });
  });
});

describe('insertionTarget', () => {
  it('adds after the selection, or at the end', () => {
    const block = { kind: 'new-block', blockType: 'text' } as const;
    expect(insertionTarget(doc, { kind: 'block', id: 'text-1' }, block)).toEqual({
      kind: 'column',
      columnId: col,
      index: 2,
    });
    expect(insertionTarget(doc, { kind: 'column', id: col }, block)).toEqual({
      kind: 'column',
      columnId: col,
      index: 3,
    });
    expect(insertionTarget(doc, null, block)).toEqual({ kind: 'rows', index: 2 });
    const section = { kind: 'section', key: 'cta' } as const;
    expect(insertionTarget(doc, { kind: 'block', id: 'text-1' }, section)).toEqual({
      kind: 'rows',
      index: 1,
    });
    expect(insertionTarget(doc, { kind: 'row', id: 'row-footer' }, section)).toEqual({
      kind: 'rows',
      index: 2,
    });
  });
});

describe('saved sections', () => {
  const footer = doc.rows[1]!;
  const link = { id: '7d3f1c9e-8a51-4c3b-9b0e-2f6d4a1e5c70', version: 3 };

  it('inserts a fresh copy linked to the saved version', () => {
    const r = ok(
      applyDrop(
        doc,
        { kind: 'saved-section', sectionId: link.id, version: 3, row: footer },
        { kind: 'rows', index: 0 },
      ),
    );
    const row = r.doc.rows[0]!;
    expect(row.savedSection).toEqual(link);
    expect(row.id).not.toBe(footer.id);
    expect(row.columns[0]!.blocks[0]!.id).not.toBe(footer.columns[0]!.blocks[0]!.id);
    expect(r.select).toEqual({ kind: 'row', id: row.id });
  });

  it('replaces a copy with a newer version in place, refusing past the block limit', () => {
    const inserted = ok(
      applyDrop(
        doc,
        { kind: 'saved-section', sectionId: link.id, version: 3, row: footer },
        { kind: 'rows', index: 1 },
      ),
    );
    const rowId = inserted.doc.rows[1]!.id;
    const newer = { ...footer, backgroundColor: '#eeeeee' };
    const r = replaceWithSavedSection(inserted.doc, rowId, newer, { ...link, version: 4 });
    const done = ok(r as DropResult);
    expect(done.doc.rows).toHaveLength(inserted.doc.rows.length);
    expect(done.doc.rows[1]).toMatchObject({
      backgroundColor: '#eeeeee',
      savedSection: { ...link, version: 4 },
    });
    // A "Show to" rule belongs to this email's row, not to the saved section (ADR-0026).
    const rule = {
      match: 'all' as const,
      rules: [{ field: 'contact.plan', op: 'is' as const, value: 'Pro' }],
    };
    const ruled = {
      ...done.doc,
      rows: done.doc.rows.map((row, i) => (i === 1 ? { ...row, showIf: rule } : row)),
    };
    const kept = ok(
      replaceWithSavedSection(ruled, done.doc.rows[1]!.id, newer, {
        ...link,
        version: 5,
      }) as DropResult,
    );
    expect(kept.doc.rows[1]!.showIf).toEqual(rule);
    const theirs = { ...newer, showIf: { ...rule, match: 'any' as const } };
    const plain = ok(
      replaceWithSavedSection(done.doc, done.doc.rows[1]!.id, theirs, {
        ...link,
        version: 6,
      }) as DropResult,
    );
    expect(plain.doc.rows[1]!.showIf).toBeUndefined();

    const big = {
      ...footer,
      columns: [
        {
          ...footer.columns[0]!,
          blocks: Array.from({ length: 50 }, (_, i) => ({
            ...footer.columns[0]!.blocks[0]!,
            id: `b${i}`,
          })),
        },
      ],
    };
    let full = inserted.doc;
    for (let i = 0; i < 9; i++) {
      full = {
        ...full,
        rows: [
          ...full.rows,
          {
            ...big,
            id: `big${i}`,
            columns: [
              {
                ...big.columns[0]!,
                id: `c${i}`,
                blocks: big.columns[0]!.blocks.map((b) => ({ ...b, id: `${b.id}-${i}` })),
              },
            ],
          },
        ],
      };
    }
    expect(replaceWithSavedSection(full, rowId, big, link)).toHaveProperty('refused');
    expect(replaceWithSavedSection(doc, 'missing', footer, link)).toEqual({
      refused: 'That section no longer exists.',
    });
  });
});
