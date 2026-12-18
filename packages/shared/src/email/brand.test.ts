import { describe, expect, it } from 'vitest';
import {
  applyBrandKit,
  brandIssues,
  brandKitSchema,
  defaultBrandKit,
  type BrandKit,
} from './brand.js';
import { emailDocumentSchema, type EmailDocument } from './document.js';
import { savedRowSchema, sectionPublishSchema } from './sections.js';
import { starterDocument } from './starter.js';

const KIT_ID = '7d3f1c9e-8a51-4c3b-9b0e-2f6d4a1e5c70';
const kit = (): BrandKit =>
  brandKitSchema.parse({
    ...defaultBrandKit(),
    logo: { src: 'https://cdn.example/logo.png', alt: 'Acme', width: 120 },
    colours: {
      primary: '#e8590c',
      secondary: '#1f2933',
      text: '#212529',
      link: '#e8590c',
      background: '#fff4e6',
      contentBackground: '#ffffff',
    },
    palette: ['#ffd8a8'],
    fonts: { body: 'verdana', heading: 'georgia' },
    button: { backgroundColor: '#e8590c', textColor: '#ffffff', borderRadius: 20, fontWeight: 700 },
  });

function withLogo(): EmailDocument {
  const doc = starterDocument();
  doc.rows[0]!.columns[0]!.blocks.unshift({
    id: 'logo',
    type: 'image',
    src: '',
    alt: '',
    align: 'center',
    borderRadius: 0,
    brandLogo: true,
    padding: { top: 0, right: 0, bottom: 0, left: 0 },
  });
  return emailDocumentSchema.parse(doc);
}

describe('brand kits', () => {
  it('applies settings, button style and logo without changing the input', () => {
    const doc = withLogo();
    const before = JSON.parse(JSON.stringify(doc)) as EmailDocument;
    const out = applyBrandKit(doc, KIT_ID, kit());
    expect(doc).toEqual(before);
    expect(out.settings).toMatchObject({
      brandKitId: KIT_ID,
      backgroundColor: '#fff4e6',
      textColor: '#212529',
      linkColor: '#e8590c',
      fontFamily: 'verdana',
      headingFontFamily: 'georgia',
    });
    const blocks = out.rows[0]!.columns[0]!.blocks;
    expect(blocks.find((b) => b.type === 'button')).toMatchObject({
      backgroundColor: '#e8590c',
      textColor: '#ffffff',
      borderRadius: 20,
      fontWeight: 700,
      label: 'Read more',
    });
    expect(blocks[0]).toMatchObject({
      src: 'https://cdn.example/logo.png',
      alt: 'Acme',
      width: 120,
    });
    expect(emailDocumentSchema.safeParse(out).success).toBe(true);
    // Applying a kit leaves nothing for the brand check to report.
    expect(brandIssues(out, kit(), 'Acme').filter((i) => i.code !== 'BRAND_COLOUR')).toEqual([]);
  });

  it('always allows white and black, even when the kit does not list them', () => {
    const k = kit();
    k.colours.contentBackground = '#fafafa';
    k.button.textColor = '#fafafa';
    const doc = applyBrandKit(withLogo(), KIT_ID, k);
    const row = doc.rows[0]!;
    row.backgroundColor = '#FFFFFF';
    row.columns[0]!.backgroundColor = '#000000';
    const flagged = brandIssues(doc, k, 'Acme').filter(
      (i) => i.code === 'BRAND_COLOUR' && i.rowId === row.id && !i.blockId,
    );
    expect(flagged).toEqual([]);
    row.backgroundColor = '#123456';
    expect(brandIssues(doc, k, 'Acme').some((i) => i.rowId === row.id && !i.blockId)).toBe(true);
  });

  it('reports colours, fonts and buttons that stray from the kit, by item', () => {
    const doc = applyBrandKit(withLogo(), KIT_ID, kit());
    const row = doc.rows[0]!;
    row.backgroundColor = '#ffd8a8'; // in the palette: fine
    row.columns[0]!.backgroundColor = '#123456';
    const heading = row.columns[0]!.blocks.find((b) => b.type === 'heading')!;
    if (heading.type === 'heading') {
      heading.color = '#00ff00';
      heading.fontFamily = 'courier';
    }
    const button = row.columns[0]!.blocks.find((b) => b.type === 'button')!;
    if (button.type === 'button') button.borderRadius = 0;
    doc.settings.linkColor = '#0000ff';

    const issues = brandIssues(doc, kit(), 'Acme');
    const summary = issues.map((i) => [i.code, i.blockId ?? i.columnId ?? i.rowId ?? 'email']);
    expect(summary).toEqual(
      expect.arrayContaining([
        ['BRAND_COLOUR', 'email'],
        ['BRAND_COLOUR', row.columns[0]!.id],
        ['BRAND_COLOUR', heading.id],
        ['BRAND_FONT', heading.id],
        ['BRAND_BUTTON', button.id],
      ]),
    );
    // The footer's grey text is not a kit colour either.
    expect(issues.find((i) => i.blockId === 'footer-text')?.message).toBe(
      'The text colour #616e7c is not in the “Acme” brand kit',
    );
    expect(issues.some((i) => i.rowId === row.id && !i.columnId)).toBe(false);
    expect(issues.find((i) => i.code === 'BRAND_BUTTON')!.severity).toBe('info');
  });

  it('validates kits: hex colours, safe logo addresses, known fonts', () => {
    const base = defaultBrandKit();
    expect(brandKitSchema.safeParse(base).success).toBe(true);
    expect(
      brandKitSchema.safeParse({ ...base, colours: { ...base.colours, text: 'red' } }).success,
    ).toBe(false);
    for (const src of [
      'javascript:alert(1)',
      'http://x" onerror="y',
      '',
      'data:image/png;base64,AA',
    ]) {
      expect(
        brandKitSchema.safeParse({ ...base, logo: { src, alt: 'Logo', width: 100 } }).success,
        src,
      ).toBe(false);
    }
    expect(
      brandKitSchema.safeParse({ ...base, fonts: { body: 'comic', heading: 'arial' } }).success,
    ).toBe(false);
    expect(brandKitSchema.safeParse({ ...base, palette: Array(9).fill('#ffffff') }).success).toBe(
      false,
    );
  });
});

describe('saved section rows', () => {
  it('drops the saved-section link and enforces the size cap', () => {
    const row = {
      ...starterDocument().rows[1]!,
      savedSection: { id: KIT_ID, version: 3 },
    };
    const parsed = savedRowSchema.parse(row);
    expect(parsed).not.toHaveProperty('savedSection');
    const huge = {
      ...row,
      columns: [
        {
          ...row.columns[0]!,
          blocks: [0, 1, 2].map((i) => ({
            id: `h${i}`,
            type: 'html',
            html: 'x'.repeat(19_000),
            padding: { top: 0, right: 0, bottom: 0, left: 0 },
          })),
        },
      ],
    };
    expect(savedRowSchema.safeParse(huge).success).toBe(false);
    expect(sectionPublishSchema.safeParse({ basedOn: 0, row }).success).toBe(false);
  });
});
