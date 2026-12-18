import { describe, expect, it } from 'vitest';
import { emailDocumentSchema, starterDocument } from '@mailora/shared';
import { applyDrop, insertionTarget, type DropResult } from './drop';
import { blockById, findBlock } from './model';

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
