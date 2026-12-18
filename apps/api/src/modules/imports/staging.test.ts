import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { STAGE_BATCH_SIZE, sniffDelimiter, stageCsv, type StagedRow } from './staging.js';

function chunks(text: string, size = 7): AsyncIterable<Buffer> {
  const buf = Buffer.from(text);
  const parts: Buffer[] = [];
  for (let i = 0; i < buf.length; i += size) parts.push(buf.subarray(i, i + size));
  return Readable.from(parts);
}

async function stage(text: string, limits = { maxBytes: 1_000_000, maxRows: 10_000 }, size = 7) {
  const batches: StagedRow[][] = [];
  const result = await stageCsv(chunks(text, size), limits, async (rows) => {
    batches.push(rows);
  });
  return { result, batches };
}

describe('sniffDelimiter', () => {
  it('picks the most frequent delimiter outside quotes on the first line', () => {
    expect(sniffDelimiter('a,b,c\n1;2;3;4;5')).toBe(',');
    expect(sniffDelimiter('\uFEFFa;b;"x,y,z"\n')).toBe(';');
    expect(sniffDelimiter('a\tb\tc')).toBe('\t');
    expect(sniffDelimiter('a|b|c')).toBe('|');
    expect(sniffDelimiter('email')).toBe(',');
  });
});

describe('stageCsv', () => {
  it('parses across chunk boundaries, including multi-byte characters', async () => {
    const { result, batches } = await stage(
      'email,name\nzoë@example.com,Zoë\nb@example.com,"B, ""Bee"""\n',
      {
        maxBytes: 1_000_000,
        maxRows: 10,
      },
      3,
    );
    expect(result).toEqual({ headers: ['email', 'name'], totalRows: 2 });
    expect(batches.flat()).toEqual([
      { rowNumber: 2, values: ['zoë@example.com', 'Zoë'] },
      { rowNumber: 3, values: ['b@example.com', 'B, "Bee"'] },
    ]);
  });

  it('writes in bounded batches', async () => {
    const rows = Array.from({ length: STAGE_BATCH_SIZE * 2 + 3 }, (_, i) => `p${i}@example.com`);
    const { batches } = await stage(
      `email\n${rows.join('\n')}\n`,
      { maxBytes: 1_000_000, maxRows: 10_000 },
      4096,
    );
    expect(batches.map((b) => b.length)).toEqual([STAGE_BATCH_SIZE, STAGE_BATCH_SIZE, 3]);
  });

  it('cuts off a streamed body as soon as it passes the byte limit', async () => {
    let pulled = 0;
    async function* endless() {
      for (;;) {
        pulled += 1;
        yield Buffer.from('a@example.com,xxxxxxxxxxxxxxxxxxxx\n');
      }
    }
    await expect(
      stageCsv(endless(), { maxBytes: 1_000, maxRows: 1_000_000 }, async () => {}),
    ).rejects.toMatchObject({ statusCode: 413, code: 'IMPORT_TOO_LARGE' });
    expect(pulled).toBeLessThan(40);
  });

  it('trims rows to the header width and flags over-long cells', async () => {
    const { batches } = await stage(
      `email\na@example.com,extra\nb@example.com${'x'.repeat(2_001)}\n`,
    );
    expect(batches.flat()[0]).toEqual({ rowNumber: 2, values: ['a@example.com'] });
    expect(batches.flat()[1]!.error).toMatch(/longer than 2000/);
    expect(batches.flat()[1]!.values[0]).toHaveLength(2_000);
  });

  it('numbers rows by their line in the file, across blank lines and multi-line cells', async () => {
    const { result, batches } = await stage(
      'email,note\na@x.co,1\n\n,,\nb@x.co,"two\nlines"\nc@x.co,3\n',
    );
    expect(result.totalRows).toBe(3);
    expect(batches.flat().map((r) => r.rowNumber)).toEqual([2, 5, 7]);
  });

  it('strips NUL bytes and marks the row failed', async () => {
    const { batches } = await stage('email,note\na@x.co,b\u0000c\nd@x.co,ok\n');
    expect(batches.flat()[0]).toEqual({
      rowNumber: 2,
      values: ['a@x.co', 'bc'],
      error: 'A value contains an invalid character (NUL)',
    });
    expect(batches.flat()[1]!.error).toBeUndefined();
  });
});
