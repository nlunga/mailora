/**
 * What happens when something is dropped (or added with a click) somewhere.
 * Pure, so drag-and-drop and its keyboard alternatives share one tested path.
 */
import type { EmailBlockType, EmailDocument, EmailRow } from '@mailora/shared';
import { createBlock, createLayoutRow, createSection, type SectionKey } from './blocks';
import {
  addRefusal,
  documentIds,
  findBlock,
  findColumn,
  insertBlock,
  insertRow,
  moveBlock,
  moveRow,
  rowIndex,
  savedSectionCopy,
  type Selection,
} from './model';
import { EMAIL_LIMITS } from '@mailora/shared';

export type DragPayload =
  | { kind: 'new-block'; blockType: EmailBlockType }
  | { kind: 'section'; key: SectionKey }
  | { kind: 'layout'; widths: number[] | number }
  | { kind: 'block'; id: string }
  | { kind: 'row'; id: string }
  /** A copy of an organisation's saved section, linked to its version. */
  | { kind: 'saved-section'; sectionId: string; version: number; row: EmailRow };

/** Inside a column at a block position, or between rows. */
export type DropTarget =
  { kind: 'column'; columnId: string; index: number } | { kind: 'rows'; index: number };

export type DropResult = { doc: EmailDocument; select: Selection } | { refused: string };

/** Whether a payload goes into a column (blocks) or between rows. */
export function isBlockPayload(p: DragPayload): boolean {
  return p.kind === 'new-block' || p.kind === 'block';
}

export function applyDrop(
  doc: EmailDocument,
  payload: DragPayload,
  target: DropTarget,
): DropResult {
  const taken = documentIds(doc);
  if (payload.kind === 'new-block') {
    const block = createBlock(payload.blockType, taken, doc.settings);
    if (target.kind === 'column') {
      const refusal = addRefusal(doc, 1) ?? columnFull(doc, target.columnId);
      if (refusal) return { refused: refusal };
      return {
        doc: insertBlock(doc, block, target.columnId, target.index),
        select: { kind: 'block', id: block.id },
      };
    }
    // A block dropped between rows gets a new one-column row.
    const refusal = addRefusal(doc, 1, 1);
    if (refusal) return { refused: refusal };
    const row = createLayoutRow(1, taken);
    row.columns[0]!.blocks.push(block);
    return { doc: insertRow(doc, row, target.index), select: { kind: 'block', id: block.id } };
  }
  if (payload.kind === 'block') {
    if (!findBlock(doc, payload.id)) return { doc, select: null };
    if (target.kind === 'column') {
      const refusal = sameColumn(doc, payload.id, target.columnId)
        ? null
        : columnFull(doc, target.columnId);
      if (refusal) return { refused: refusal };
      return {
        doc: moveBlock(doc, payload.id, target.columnId, target.index),
        select: { kind: 'block', id: payload.id },
      };
    }
    const refusal = addRefusal(doc, 0, 1);
    if (refusal) return { refused: refusal };
    const row = createLayoutRow(1, taken);
    const withRow = insertRow(doc, row, target.index);
    return {
      doc: moveBlock(withRow, payload.id, row.columns[0]!.id, 0),
      select: { kind: 'block', id: payload.id },
    };
  }
  const index =
    target.kind === 'rows'
      ? target.index
      : rowIndex(doc, findColumnRowId(doc, target.columnId)) + 1;
  if (payload.kind === 'row') {
    return { doc: moveRow(doc, payload.id, index), select: { kind: 'row', id: payload.id } };
  }
  const row =
    payload.kind === 'section'
      ? createSection(payload.key, taken, doc.settings)
      : payload.kind === 'saved-section'
        ? savedSectionCopy(payload.row, { id: payload.sectionId, version: payload.version }, taken)
        : createLayoutRow(payload.widths, taken);
  const blocks = row.columns.reduce((n, c) => n + c.blocks.length, 0);
  const refusal = addRefusal(doc, blocks, 1);
  if (refusal) return { refused: refusal };
  return { doc: insertRow(doc, row, index), select: { kind: 'row', id: row.id } };
}

function findColumnRowId(doc: EmailDocument, columnId: string): string {
  const at = findColumn(doc, columnId);
  return at ? doc.rows[at.row]!.id : '';
}

function sameColumn(doc: EmailDocument, blockId: string, columnId: string): boolean {
  const b = findBlock(doc, blockId);
  const c = findColumn(doc, columnId);
  return !!b && !!c && b.row === c.row && b.column === c.column;
}

function columnFull(doc: EmailDocument, columnId: string): string | null {
  const at = findColumn(doc, columnId);
  if (!at) return 'That column no longer exists.';
  return doc.rows[at.row]!.columns[at.column]!.blocks.length >= EMAIL_LIMITS.blocksPerColumn
    ? `A column can have at most ${EMAIL_LIMITS.blocksPerColumn} blocks.`
    : null;
}

/**
 * Where a click in the library adds something: after the selected block (or
 * at the end of the selected column) for blocks; after the selected row for
 * sections and layouts; otherwise at the end of the email.
 */
export function insertionTarget(
  doc: EmailDocument,
  selection: Selection,
  payload: DragPayload,
): DropTarget {
  if (isBlockPayload(payload) && selection) {
    if (selection.kind === 'block') {
      const at = findBlock(doc, selection.id);
      if (at)
        return {
          kind: 'column',
          columnId: doc.rows[at.row]!.columns[at.column]!.id,
          index: at.index + 1,
        };
    }
    if (selection.kind === 'column') {
      const at = findColumn(doc, selection.id);
      if (at) {
        const column = doc.rows[at.row]!.columns[at.column]!;
        return { kind: 'column', columnId: column.id, index: column.blocks.length };
      }
    }
  }
  if (selection) {
    const id =
      selection.kind === 'row'
        ? selection.id
        : selection.kind === 'column'
          ? findColumnRowId(doc, selection.id)
          : (() => {
              const at = findBlock(doc, selection.id);
              return at ? doc.rows[at.row]!.id : '';
            })();
    const at = rowIndex(doc, id);
    if (at !== -1) return { kind: 'rows', index: at + 1 };
  }
  return { kind: 'rows', index: doc.rows.length };
}
