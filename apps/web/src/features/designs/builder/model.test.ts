import { describe, expect, it } from 'vitest';
import {
  EMAIL_BLOCK_TYPES,
  EMAIL_LIMITS,
  emailDocumentSchema,
  starterDocument,
  type EmailDocument,
} from '@mailora/shared';
import { LAYOUTS, SECTIONS, createBlock, createLayoutRow, createSection } from './blocks';
import {
  GROUP_WINDOW_MS,
  HISTORY_LIMIT,
  addRefusal,
  blockById,
  blockCount,
  builderReducer,
  documentIds,
  duplicateBlock,
  duplicateRow,
  findBlock,
  initialState,
  insertBlock,
  insertRow,
  moveBlock,
  moveRow,
  removeBlock,
  setRowLayout,
  updateBlock,
  type BuilderState,
} from './model';

function ids(doc: EmailDocument, rowIdx = 0, colIdx = 0) {
  return doc.rows[rowIdx]!.columns[colIdx]!.blocks.map((b) => b.id);
}
const valid = (doc: EmailDocument) => emailDocumentSchema.safeParse(doc).success;

describe('library output', () => {
  it('creates blocks, layouts and sections that pass the document schema', () => {
    let doc = starterDocument();
    const taken = documentIds(doc);
    for (const type of EMAIL_BLOCK_TYPES) {
      doc = insertBlock(
        doc,
        createBlock(type, taken, doc.settings),
        doc.rows[0]!.columns[0]!.id,
        0,
      );
    }
    for (const l of LAYOUTS) doc = insertRow(doc, createLayoutRow(l.widths, taken), 0);
    for (const s of SECTIONS) doc = insertRow(doc, createSection(s.key, taken, doc.settings), 0);
    const parsed = emailDocumentSchema.safeParse(doc);
    expect(parsed.success, JSON.stringify(parsed.error?.issues.slice(0, 3))).toBe(true);
    expect(documentIds(doc).size).toBe(taken.size); // every id unique
  });

  it('puts the unsubscribe link in the footer section', () => {
    const row = createSection('footer', new Set(), starterDocument().settings);
    expect(JSON.stringify(row)).toContain('{{unsubscribe_url}}');
  });
});

describe('document operations', () => {
  const doc = starterDocument();
  const col = doc.rows[0]!.columns[0]!.id;
  const [h, t, b] = ids(doc);

  it('moves a block within its column, counting the drop position before the move', () => {
    expect(ids(moveBlock(doc, h!, col, 3))).toEqual([t, b, h]);
    expect(ids(moveBlock(doc, b!, col, 0))).toEqual([b, h, t]);
    expect(ids(moveBlock(doc, h!, col, 2))).toEqual([t, h, b]);
    // Dropping a block just before or after itself changes nothing.
    expect(moveBlock(doc, t!, col, 1)).toBe(doc);
    expect(moveBlock(doc, t!, col, 2)).toBe(doc);
  });

  it('moves a block to another column', () => {
    const footerCol = doc.rows[1]!.columns[0]!.id;
    const next = moveBlock(doc, b!, footerCol, 0);
    expect(ids(next)).toEqual([h, t]);
    expect(ids(next, 1)[0]).toBe(b);
    expect(valid(next)).toBe(true);
  });

  it('moves rows', () => {
    const [r1, r2] = doc.rows.map((r) => r.id);
    expect(moveRow(doc, r1!, 2).rows.map((r) => r.id)).toEqual([r2, r1]);
    expect(moveRow(doc, r2!, 0).rows.map((r) => r.id)).toEqual([r2, r1]);
    expect(moveRow(doc, r1!, 1)).toBe(doc);
  });

  it('duplicates blocks and rows with fresh ids, right after the original', () => {
    const d = duplicateBlock(doc, t!);
    expect(ids(d.doc)).toEqual([h, t, d.id, b]);
    expect(d.id).not.toBe(t);
    expect({ ...blockById(d.doc, d.id)!, id: t }).toEqual(blockById(doc, t!));

    const r = duplicateRow(doc, doc.rows[0]!.id);
    expect(r.doc.rows).toHaveLength(3);
    expect(r.doc.rows[1]!.id).toBe(r.id);
    expect(documentIds(r.doc).size).toBe(documentIds(doc).size * 2 - 3); // footer ids not doubled
    expect(valid(r.doc)).toBe(true);
  });

  it('keeps id and type when updating a block', () => {
    const next = updateBlock(doc, b!, { id: 'other', type: 'text', label: 'Go' } as never);
    expect(blockById(next, b!)).toMatchObject({ id: b, type: 'button', label: 'Go' });
    expect(blockById(doc, b!)).toMatchObject({ label: 'Read more' }); // original untouched
    expect(next.rows[1]).toBe(doc.rows[1]); // unchanged rows are shared
  });

  it('changes column layouts without losing blocks', () => {
    const rowId = doc.rows[0]!.id;
    const three = setRowLayout(doc, rowId, 3);
    expect(three.rows[0]!.columns).toHaveLength(3);
    expect(ids(three)).toEqual([h, t, b]);
    const split = setRowLayout(three, rowId, [33, 67]);
    expect(split.rows[0]!.columns.map((c) => c.width)).toEqual([33, 67]);
    expect(valid(split)).toBe(true);
    // Moving a block into the third column, then removing it: the block survives.
    const moved = moveBlock(three, h!, three.rows[0]!.columns[2]!.id, 0);
    const back = setRowLayout(moved, rowId, 1);
    expect(ids(back).sort()).toEqual([h, t, b].sort());
    expect(back.rows[0]!.columns[0]!.width).toBeUndefined();
    expect(setRowLayout(doc, rowId, 5)).toBe(doc);
  });

  it('refuses additions past the document limits', () => {
    expect(addRefusal(doc, 1)).toBeNull();
    expect(addRefusal(doc, EMAIL_LIMITS.blocks)).toMatch(/at most 500 blocks/);
    expect(addRefusal({ ...doc, rows: Array(EMAIL_LIMITS.rows).fill(doc.rows[0]) }, 0, 1)).toMatch(
      /sections/,
    );
    let full = doc;
    const taken = documentIds(doc);
    for (let i = blockCount(doc); i < EMAIL_LIMITS.blocksPerColumn + 3; i++) {
      full = insertBlock(full, createBlock('spacer', taken, doc.settings), col, 0);
    }
    expect(full.rows[0]!.columns[0]!.blocks).toHaveLength(EMAIL_LIMITS.blocksPerColumn);
    expect(duplicateBlock(full, h!).doc).toBe(full);
  });
});

describe('reducer history', () => {
  const start = () => initialState(starterDocument());
  const edit = (s: BuilderState, label: string, group?: string, now = 0) =>
    builderReducer(s, {
      type: 'edit',
      apply: (d) => updateBlock(d, 'button-1', { label }),
      group,
      now,
    });
  const label = (s: BuilderState) => (blockById(s.doc, 'button-1') as { label: string }).label;

  it('undoes and redoes edits, and a new edit clears the redo stack', () => {
    let s = edit(start(), 'One');
    s = edit(s, 'Two');
    expect(label(s)).toBe('Two');
    s = builderReducer(s, { type: 'undo' });
    expect(label(s)).toBe('One');
    s = builderReducer(s, { type: 'undo' });
    expect(label(s)).toBe('Read more');
    expect(builderReducer(s, { type: 'undo' })).toBe(s);
    s = builderReducer(s, { type: 'redo' });
    expect(label(s)).toBe('One');
    s = edit(s, 'Three');
    expect(s.future).toEqual([]);
    expect(builderReducer(s, { type: 'redo' })).toBe(s);
  });

  it('merges typing in one field into a single undo step', () => {
    let s = edit(start(), 'C', 'label', 0);
    s = edit(s, 'Cl', 'label', 300);
    s = edit(s, 'Cli', 'label', 600);
    expect(s.past).toHaveLength(1);
    s = edit(s, 'Click', 'label', 600 + GROUP_WINDOW_MS + 1); // a pause starts a new step
    expect(s.past).toHaveLength(2);
    s = builderReducer(s, { type: 'undo' });
    expect(label(s)).toBe('Cli');
    s = builderReducer(s, { type: 'undo' });
    expect(label(s)).toBe('Read more');
  });

  it('caps history and counts changes for autosave', () => {
    let s = start();
    for (let i = 0; i < HISTORY_LIMIT + 20; i++) s = edit(s, `L${i}`);
    expect(s.past).toHaveLength(HISTORY_LIMIT);
    expect(s.changeCount).toBe(HISTORY_LIMIT + 20);
    s = builderReducer(s, { type: 'undo' });
    expect(s.changeCount).toBe(HISTORY_LIMIT + 21);
  });

  it('drops a selection whose block was removed, including on undo', () => {
    let s = start();
    s = builderReducer(s, {
      type: 'edit',
      apply: (d) => d,
      select: { kind: 'block', id: 'text-1' },
    });
    expect(s.selection).toEqual({ kind: 'block', id: 'text-1' });
    s = builderReducer(s, { type: 'edit', apply: (d) => removeBlock(d, 'text-1') });
    expect(s.selection).toBeNull();
    expect(findBlock(s.doc, 'text-1')).toBeNull();
    s = builderReducer(s, { type: 'undo' });
    expect(findBlock(s.doc, 'text-1')).not.toBeNull();
    expect(
      builderReducer(s, { type: 'select', selection: { kind: 'row', id: 'nope' } }).selection,
    ).toBeNull();
  });

  it('shows refusals as a notice without changing the document', () => {
    const s = builderReducer(start(), { type: 'edit', apply: () => ({ refused: 'Too many' }) });
    expect(s.notice).toBe('Too many');
    expect(s.past).toHaveLength(0);
    expect(s.changeCount).toBe(0);
  });
});
