import { Readable } from 'node:stream';
import { CsvError, parse } from 'csv-parse';
import { IMPORT_LIMITS } from '@mailora/shared';
import { AppError } from '../../lib/errors.js';

/** Rows written to the staging table per INSERT. */
export const STAGE_BATCH_SIZE = 500;

export interface StagedRow {
  /** Line of the file where the row starts (the header is line 1). */
  rowNumber: number;
  values: string[];
  /** Set when the row is already known to be unusable (e.g. an over-long cell). */
  error?: string;
}

export interface StageLimits {
  maxBytes: number;
  maxRows: number;
}

export interface StageResult {
  headers: string[];
  totalRows: number;
}

const DELIMITERS = [',', ';', '\t', '|'] as const;
const SNIFF_BYTES = 64 * 1024;

export const fileTooLarge = (maxBytes: number) =>
  new AppError(
    413,
    'IMPORT_TOO_LARGE',
    `The file is larger than ${formatBytes(maxBytes)}. Split it into smaller files.`,
  );

function formatBytes(n: number): string {
  return n >= 1024 * 1024 ? `${Math.round(n / (1024 * 1024))} MB` : `${Math.round(n / 1024)} KB`;
}

/**
 * Pick the delimiter that occurs most often, outside quotes, in the first
 * line. Spreadsheet exports use ; in locales with a decimal comma, and tabs
 * are common in copy-pasted data. Defaults to a comma.
 */
export function sniffDelimiter(head: string): string {
  const counts = new Map<string, number>(DELIMITERS.map((d) => [d, 0]));
  let quoted = false;
  for (const ch of head.replace(/^\uFEFF/, '')) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === '\n' || ch === '\r')) break;
    else if (!quoted && counts.has(ch)) counts.set(ch, counts.get(ch)! + 1);
  }
  let best = ',';
  for (const d of DELIMITERS) if (counts.get(d)! > counts.get(best)!) best = d;
  return best;
}

/** Chunks of the request body, failing as soon as it passes `maxBytes`. */
async function* limitBytes(source: AsyncIterable<Buffer>, maxBytes: number) {
  let total = 0;
  for await (const chunk of source) {
    total += chunk.length;
    if (total > maxBytes) throw fileTooLarge(maxBytes);
    yield chunk;
  }
}

function headerCells(record: string[]): string[] {
  return record.map((cell, i) => {
    const h = cell.trim().slice(0, IMPORT_LIMITS.maxHeaderLength);
    return h || `Column ${i + 1}`;
  });
}

/**
 * Parse a CSV stream and hand its data rows to `writeBatch` in batches of
 * STAGE_BATCH_SIZE, never holding more than one batch in memory. The first
 * record is the header row. Rows wider than the header are cut to its width;
 * a cell over the length limit marks the row failed rather than failing the file.
 */
export async function stageCsv(
  source: AsyncIterable<Buffer>,
  limits: StageLimits,
  writeBatch: (rows: StagedRow[]) => Promise<void>,
): Promise<StageResult> {
  const chunks = limitBytes(source, limits.maxBytes);

  // Read just enough to see the first line, to choose the delimiter.
  const head: Buffer[] = [];
  let headBytes = 0;
  for (;;) {
    const next = await chunks.next();
    if (next.done) break;
    head.push(next.value);
    headBytes += next.value.length;
    if (next.value.includes(0x0a) || headBytes >= SNIFF_BYTES) break;
  }
  const delimiter = sniffDelimiter(Buffer.concat(head).toString('utf8'));

  const input = Readable.from(
    (async function* () {
      yield* head;
      yield* chunks;
    })(),
  );
  const parser = parse({
    delimiter,
    bom: true,
    relax_column_count: true,
    // Accept stray quotes inside unquoted cells (e.g. =HYPERLINK("x")); an
    // unclosed quoted cell is still an error.
    relax_quotes: true,
    skip_empty_lines: true,
    skip_records_with_empty_values: true,
    // Report where each record sits in the file, so the problem report can
    // name real line numbers even when blank lines were skipped.
    info: true,
    // Bounds the parser's buffers: one malformed quote cannot swallow the file.
    max_record_size: IMPORT_LIMITS.maxColumns * IMPORT_LIMITS.maxCellLength,
  });
  input.on('error', (err) => parser.destroy(err));
  input.pipe(parser);

  let headers: string[] | null = null;
  let totalRows = 0;
  let batch: StagedRow[] = [];
  try {
    for await (const { record: raw, info } of parser as AsyncIterable<{
      record: string[];
      info: { lines: number };
    }>) {
      // PostgreSQL text and jsonb cannot hold NUL; mis-encoded exports contain it.
      const hasNul = raw.some((v) => v.includes('\u0000'));
      const record = hasNul ? raw.map((v) => v.replaceAll('\u0000', '')) : raw;
      if (!headers) {
        if (record.length > IMPORT_LIMITS.maxColumns) {
          throw new AppError(
            400,
            'IMPORT_TOO_MANY_COLUMNS',
            `The file has ${record.length} columns; the limit is ${IMPORT_LIMITS.maxColumns}.`,
          );
        }
        headers = headerCells(record);
        continue;
      }
      totalRows += 1;
      if (totalRows > limits.maxRows) {
        throw new AppError(
          400,
          'IMPORT_TOO_MANY_ROWS',
          `The file has more than ${limits.maxRows.toLocaleString('en')} rows. Split it into smaller files.`,
        );
      }
      // info.lines is where the record ends; a quoted cell may span lines.
      const rowNumber = info.lines - raw.reduce((n, v) => n + (v.match(/\n/g)?.length ?? 0), 0);
      const values = record.slice(0, headers.length);
      const tooLong = values.some((v) => v.length > IMPORT_LIMITS.maxCellLength);
      batch.push(
        tooLong
          ? {
              rowNumber,
              values: values.map((v) => v.slice(0, IMPORT_LIMITS.maxCellLength)),
              error: `A value is longer than ${IMPORT_LIMITS.maxCellLength} characters`,
            }
          : hasNul
            ? { rowNumber, values, error: 'A value contains an invalid character (NUL)' }
            : { rowNumber, values },
      );
      if (batch.length >= STAGE_BATCH_SIZE) {
        await writeBatch(batch);
        batch = [];
      }
    }
  } catch (err) {
    input.destroy();
    if (err instanceof CsvError) {
      // The parser's own message may quote file content; give the line only.
      const line = typeof err.lines === 'number' ? ` near line ${err.lines}` : '';
      throw new AppError(
        400,
        'IMPORT_INVALID_CSV',
        `The file could not be read as CSV${line}. Check for unclosed quotes.`,
      );
    }
    throw err;
  }
  if (batch.length > 0) await writeBatch(batch);
  if (!headers) throw new AppError(400, 'IMPORT_EMPTY', 'The file is empty.');
  if (totalRows === 0) {
    throw new AppError(400, 'IMPORT_NO_ROWS', 'The file has a header row but no contacts.');
  }
  return { headers, totalRows };
}
