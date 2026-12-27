/**
 * The builder's editing model: pure functions over the email document, and a
 * reducer that adds selection and undo/redo history. No React here, so every
 * operation is unit-tested directly.
 *
 * Documents are treated as immutable: each operation returns a new document
 * that shares unchanged rows, columns and blocks with the old one, so history
 * entries are cheap.
 */
import {
  EMAIL_LIMITS,
  type EmailBlock,
  type EmailColumn,
  type EmailDocument,
  type EmailRow,
  type EmailSettings,
} from '@mailora/shared';

// ---- Ids ------------------------------------------------------------------------

/** Every id used anywhere in the document. */
export function documentIds(doc: EmailDocument): Set<string> {
  const ids = new Set<string>();
  for (const r of doc.rows) {
    ids.add(r.id);
    for (const c of r.columns) {
      ids.add(c.id);
      for (const b of c.blocks) ids.add(b.id);
    }
  }
  return ids;
}

/** A short random id not already in `taken` (which it is added to). */
export function newId(taken: Set<string>, prefix = 'b'): string {
  for (;;) {
    const id = `${prefix}${Math.random().toString(36).slice(2, 10)}`;
    if (!taken.has(id)) {
      taken.add(id);
      return id;
    }
  }
}

/** A copy of a block, row or column with fresh ids throughout. */
export function withFreshIds<T extends EmailBlock | EmailColumn | EmailRow>(
  item: T,
  taken: Set<string>,
): T {
  if ('columns' in item) {
    return {
      ...item,
      id: newId(taken, 'r'),
      columns: item.columns.map((c) => withFreshIds(c, taken)),
    };
  }
  if ('blocks' in item) {
    return {
      ...item,
      id: newId(taken, 'c'),
      blocks: item.blocks.map((b) => withFreshIds(b, taken)),
    };
  }
  return { ...item, id: newId(taken, 'b') };
}

// ---- Finding things ----------------------------------------------------------------

export interface BlockLocation {
  row: number;
  column: number;
  index: number;
}

export function findBlock(doc: EmailDocument, id: string): BlockLocation | null {
  for (let r = 0; r < doc.rows.length; r++) {
    const columns = doc.rows[r]!.columns;
    for (let c = 0; c < columns.length; c++) {
      const index = columns[c]!.blocks.findIndex((b) => b.id === id);
      if (index !== -1) return { row: r, column: c, index };
    }
  }
  return null;
}

export function blockById(doc: EmailDocument, id: string): EmailBlock | null {
  const at = findBlock(doc, id);
  return at ? doc.rows[at.row]!.columns[at.column]!.blocks[at.index]! : null;
}

export function findColumn(doc: EmailDocument, id: string): { row: number; column: number } | null {
  for (let r = 0; r < doc.rows.length; r++) {
    const column = doc.rows[r]!.columns.findIndex((c) => c.id === id);
    if (column !== -1) return { row: r, column };
  }
  return null;
}

export function columnById(doc: EmailDocument, id: string): EmailColumn | null {
  const at = findColumn(doc, id);
  return at ? doc.rows[at.row]!.columns[at.column]! : null;
}

export function rowIndex(doc: EmailDocument, id: string): number {
  return doc.rows.findIndex((r) => r.id === id);
}

export function blockCount(doc: EmailDocument): number {
  let n = 0;
  for (const r of doc.rows) for (const c of r.columns) n += c.blocks.length;
  return n;
}

/** The row and column a block or column belongs to. */
export function parentsOf(doc: EmailDocument, id: string): { rowId: string; columnId?: string } {
  const b = findBlock(doc, id);
  if (b) {
    const row = doc.rows[b.row]!;
    return { rowId: row.id, columnId: row.columns[b.column]!.id };
  }
  const c = findColumn(doc, id);
  if (c) return { rowId: doc.rows[c.row]!.id };
  return { rowId: id };
}

// ---- Immutable updates -------------------------------------------------------------

function replaceAt<T>(list: readonly T[], index: number, item: T): T[] {
  const next = list.slice();
  next[index] = item;
  return next;
}

function insertAt<T>(list: readonly T[], index: number, item: T): T[] {
  const next = list.slice();
  next.splice(Math.max(0, Math.min(index, list.length)), 0, item);
  return next;
}

function mapColumn(
  doc: EmailDocument,
  at: { row: number; column: number },
  fn: (c: EmailColumn) => EmailColumn,
): EmailDocument {
  const row = doc.rows[at.row]!;
  const columns = replaceAt(row.columns, at.column, fn(row.columns[at.column]!));
  return { ...doc, rows: replaceAt(doc.rows, at.row, { ...row, columns }) };
}

/** Why an addition was refused, or null if it fits within the document limits. */
export function addRefusal(doc: EmailDocument, addBlocks: number, addRows = 0): string | null {
  if (doc.rows.length + addRows > EMAIL_LIMITS.rows) {
    return `An email can have at most ${EMAIL_LIMITS.rows} sections.`;
  }
  if (blockCount(doc) + addBlocks > EMAIL_LIMITS.blocks) {
    return `An email can have at most ${EMAIL_LIMITS.blocks} blocks.`;
  }
  return null;
}

export function insertRow(doc: EmailDocument, row: EmailRow, index: number): EmailDocument {
  return { ...doc, rows: insertAt(doc.rows, index, row) };
}

export function insertBlock(
  doc: EmailDocument,
  block: EmailBlock,
  columnId: string,
  index: number,
): EmailDocument {
  const at = findColumn(doc, columnId);
  if (!at) return doc;
  return mapColumn(doc, at, (c) =>
    c.blocks.length >= EMAIL_LIMITS.blocksPerColumn
      ? c
      : { ...c, blocks: insertAt(c.blocks, index, block) },
  );
}

export function removeBlock(doc: EmailDocument, id: string): EmailDocument {
  const at = findBlock(doc, id);
  if (!at) return doc;
  return mapColumn(doc, at, (c) => ({ ...c, blocks: c.blocks.filter((b) => b.id !== id) }));
}

export function removeRow(doc: EmailDocument, id: string): EmailDocument {
  return { ...doc, rows: doc.rows.filter((r) => r.id !== id) };
}

/**
 * Move a block to `index` in a column (its own or another). `index` counts
 * positions as they are before the move, as a drop indicator shows them.
 */
export function moveBlock(
  doc: EmailDocument,
  id: string,
  columnId: string,
  index: number,
): EmailDocument {
  const from = findBlock(doc, id);
  const to = findColumn(doc, columnId);
  if (!from || !to) return doc;
  const block = doc.rows[from.row]!.columns[from.column]!.blocks[from.index]!;
  const sameColumn = from.row === to.row && from.column === to.column;
  if (
    !sameColumn &&
    doc.rows[to.row]!.columns[to.column]!.blocks.length >= EMAIL_LIMITS.blocksPerColumn
  ) {
    return doc;
  }
  const target = sameColumn && index > from.index ? index - 1 : index;
  if (sameColumn && target === from.index) return doc;
  return insertBlock(removeBlock(doc, id), block, columnId, target);
}

/** Move a row to `index`, counted as positions are before the move. */
export function moveRow(doc: EmailDocument, id: string, index: number): EmailDocument {
  const from = rowIndex(doc, id);
  if (from === -1) return doc;
  const target = index > from ? index - 1 : index;
  if (target === from) return doc;
  const row = doc.rows[from]!;
  return insertRow(removeRow(doc, id), row, target);
}

export function duplicateBlock(doc: EmailDocument, id: string): { doc: EmailDocument; id: string } {
  const at = findBlock(doc, id);
  if (!at || addRefusal(doc, 1)) return { doc, id };
  const column = doc.rows[at.row]!.columns[at.column]!;
  if (column.blocks.length >= EMAIL_LIMITS.blocksPerColumn) return { doc, id };
  const copy = withFreshIds(column.blocks[at.index]!, documentIds(doc));
  return { doc: insertBlock(doc, copy, column.id, at.index + 1), id: copy.id };
}

export function duplicateRow(doc: EmailDocument, id: string): { doc: EmailDocument; id: string } {
  const at = rowIndex(doc, id);
  if (at === -1) return { doc, id };
  const row = doc.rows[at]!;
  const blocks = row.columns.reduce((n, c) => n + c.blocks.length, 0);
  if (addRefusal(doc, blocks, 1)) return { doc, id };
  const copy = withFreshIds(row, documentIds(doc));
  return { doc: insertRow(doc, copy, at + 1), id: copy.id };
}

export function updateBlock(
  doc: EmailDocument,
  id: string,
  patch: Partial<EmailBlock>,
): EmailDocument {
  const at = findBlock(doc, id);
  if (!at) return doc;
  return mapColumn(doc, { row: at.row, column: at.column }, (c) => ({
    ...c,
    blocks: replaceAt(c.blocks, at.index, {
      ...c.blocks[at.index]!,
      ...patch,
      id,
      type: c.blocks[at.index]!.type,
    } as EmailBlock),
  }));
}

export function updateColumn(
  doc: EmailDocument,
  id: string,
  patch: Partial<Omit<EmailColumn, 'id' | 'blocks'>>,
): EmailDocument {
  const at = findColumn(doc, id);
  if (!at) return doc;
  return mapColumn(doc, at, (c) => ({ ...c, ...patch, id: c.id, blocks: c.blocks }));
}

export function updateRow(
  doc: EmailDocument,
  id: string,
  patch: Partial<Omit<EmailRow, 'id' | 'columns'>>,
): EmailDocument {
  const at = rowIndex(doc, id);
  if (at === -1) return doc;
  const row = doc.rows[at]!;
  return { ...doc, rows: replaceAt(doc.rows, at, { ...row, ...patch, id: row.id }) };
}

/** A saved section's row as a fresh copy linked to that section and version. */
export function savedSectionCopy(
  row: EmailRow,
  link: { id: string; version: number },
  taken: Set<string>,
): EmailRow {
  const { savedSection: _old, ...content } = row;
  return { ...withFreshIds(content, taken), savedSection: link };
}

/**
 * Replace a row with a saved section's (newer) version, in the same place.
 * Refused if the new version would take the email over its block limit.
 */
export function replaceWithSavedSection(
  doc: EmailDocument,
  rowId: string,
  row: EmailRow,
  link: { id: string; version: number },
): { doc: EmailDocument; select: Selection } | { refused: string } {
  const at = rowIndex(doc, rowId);
  if (at === -1) return { refused: 'That section no longer exists.' };
  const old = doc.rows[at]!;
  const count = (r: EmailRow) => r.columns.reduce((n, c) => n + c.blocks.length, 0);
  const refusal = addRefusal(doc, Math.max(0, count(row) - count(old)));
  if (refusal) return { refused: refusal };
  const taken = documentIds(doc);
  // The row's own "Show to" rule stays: it belongs to this email, not the saved section.
  const { showIf: _theirs, ...content } = row;
  const copy = {
    ...savedSectionCopy(content, link, taken),
    ...(old.showIf ? { showIf: old.showIf } : {}),
  };
  return {
    doc: { ...doc, rows: replaceAt(doc.rows, at, copy) },
    select: { kind: 'row', id: copy.id },
  };
}

export function updateSettings(doc: EmailDocument, patch: Partial<EmailSettings>): EmailDocument {
  return { ...doc, settings: { ...doc.settings, ...patch } };
}

/**
 * Change a row's column layout. `widths` gives each column's percentage (they
 * add up to 100), or is a count for equal columns. Existing columns keep their
 * blocks; blocks of removed columns move into the last remaining column.
 */
export function setRowLayout(
  doc: EmailDocument,
  rowId: string,
  widths: number[] | number,
): EmailDocument {
  const at = rowIndex(doc, rowId);
  if (at === -1) return doc;
  const row = doc.rows[at]!;
  const count = typeof widths === 'number' ? widths : widths.length;
  if (count < 1 || count > EMAIL_LIMITS.columnsPerRow) return doc;
  const taken = documentIds(doc);
  const columns: EmailColumn[] = [];
  for (let i = 0; i < count; i++) {
    const existing = row.columns[i];
    const width = typeof widths === 'number' ? undefined : widths[i];
    if (existing) {
      const { width: _drop, ...rest } = existing;
      columns.push(width === undefined ? rest : { ...rest, width });
    } else {
      columns.push({
        id: newId(taken, 'c'),
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
        verticalAlign: 'top',
        blocks: [],
        ...(width === undefined ? {} : { width }),
      });
    }
  }
  const leftovers = row.columns.slice(count).flatMap((c) => c.blocks);
  if (leftovers.length > 0) {
    const last = columns[count - 1]!;
    const room = EMAIL_LIMITS.blocksPerColumn - last.blocks.length;
    if (leftovers.length > room) return doc; // would not fit: refuse rather than lose blocks
    columns[count - 1] = { ...last, blocks: [...last.blocks, ...leftovers] };
  }
  return { ...doc, rows: replaceAt(doc.rows, at, { ...row, columns }) };
}

// ---- Reducer with selection and history ----------------------------------------

export type Selection =
  | { kind: 'block'; id: string }
  | { kind: 'column'; id: string }
  | { kind: 'row'; id: string }
  | null;

export interface BuilderState {
  doc: EmailDocument;
  selection: Selection;
  past: EmailDocument[];
  future: EmailDocument[];
  /** Consecutive edits with the same group (e.g. typing in one field) are one undo step. */
  lastGroup: string | null;
  lastAt: number;
  /** Increases with every document change; autosave watches it. */
  changeCount: number;
  notice: string | null;
}

export const HISTORY_LIMIT = 100;
/** Edits in one group within this window merge into one undo step. */
export const GROUP_WINDOW_MS = 1500;

export type BuilderAction =
  | { type: 'select'; selection: Selection }
  | {
      type: 'edit';
      /** Returns the new document (optionally with what to select), or a refusal message. */
      apply: (
        doc: EmailDocument,
      ) => EmailDocument | { doc: EmailDocument; select: Selection } | { refused: string };
      select?: Selection;
      group?: string;
      now?: number;
    }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'reset'; doc: EmailDocument }
  | { type: 'dismissNotice' };

export function initialState(doc: EmailDocument): BuilderState {
  return {
    doc,
    selection: null,
    past: [],
    future: [],
    lastGroup: null,
    lastAt: 0,
    changeCount: 0,
    notice: null,
  };
}

/** Drop a selection that no longer exists in the document. */
function validSelection(doc: EmailDocument, s: Selection): Selection {
  if (!s) return null;
  if (s.kind === 'block') return findBlock(doc, s.id) ? s : null;
  if (s.kind === 'column') return findColumn(doc, s.id) ? s : null;
  return rowIndex(doc, s.id) === -1 ? null : s;
}

export function builderReducer(state: BuilderState, action: BuilderAction): BuilderState {
  switch (action.type) {
    case 'select':
      return { ...state, selection: validSelection(state.doc, action.selection), lastGroup: null };
    case 'edit': {
      const applied = action.apply(state.doc);
      if ('refused' in applied) return { ...state, notice: applied.refused };
      const result = 'select' in applied ? applied.doc : applied;
      const select = 'select' in applied ? applied.select : action.select;
      if (result === state.doc) {
        return select === undefined
          ? state
          : { ...state, selection: validSelection(state.doc, select) };
      }
      const now = action.now ?? Date.now();
      const merge =
        action.group !== undefined &&
        action.group === state.lastGroup &&
        now - state.lastAt < GROUP_WINDOW_MS &&
        state.past.length > 0;
      const past = merge ? state.past : [...state.past, state.doc].slice(-HISTORY_LIMIT);
      return {
        ...state,
        doc: result,
        past,
        future: [],
        selection: validSelection(result, select === undefined ? state.selection : select),
        lastGroup: action.group ?? null,
        lastAt: now,
        changeCount: state.changeCount + 1,
        notice: null,
      };
    }
    case 'undo': {
      const previous = state.past[state.past.length - 1];
      if (!previous) return state;
      return {
        ...state,
        doc: previous,
        past: state.past.slice(0, -1),
        future: [state.doc, ...state.future],
        selection: validSelection(previous, state.selection),
        lastGroup: null,
        changeCount: state.changeCount + 1,
      };
    }
    case 'redo': {
      const next = state.future[0];
      if (!next) return state;
      return {
        ...state,
        doc: next,
        past: [...state.past, state.doc],
        future: state.future.slice(1),
        selection: validSelection(next, state.selection),
        lastGroup: null,
        changeCount: state.changeCount + 1,
      };
    }
    case 'reset':
      return { ...initialState(action.doc), changeCount: state.changeCount };
    case 'dismissNotice':
      return { ...state, notice: null };
  }
}
