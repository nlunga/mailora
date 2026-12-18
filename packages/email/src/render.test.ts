import { describe, expect, it } from 'vitest';
import {
  EMAIL_FONTS,
  fillMergeFields,
  EMAIL_LIMITS,
  emailDocumentSchema,
  type EmailFont,
  knownMergeTags,
  starterDocument,
  type EmailBlock,
  type EmailDocument,
  type EmailDocumentInput,
} from '@mailora/shared';
import { renderEmailDocument } from './render.js';
import { documentToMjml } from './to-mjml.js';

const box = { top: 10, right: 25, bottom: 10, left: 25 };

/** A one-row document holding the given blocks. */
function withBlocks(
  blocks: unknown[],
  settings: Partial<EmailDocumentInput['settings']> = {},
): EmailDocument {
  const base = starterDocument();
  return emailDocumentSchema.parse({
    ...base,
    settings: { ...base.settings, ...settings },
    rows: [
      {
        id: 'r1',
        padding: box,
        columns: [{ id: 'c1', padding: { top: 0, right: 0, bottom: 0, left: 0 }, blocks }],
      },
    ],
  });
}

const tags = knownMergeTags(['plan']);

describe('renderEmailDocument', () => {
  it('renders responsive HTML for every block type', async () => {
    const doc = withBlocks(
      [
        { id: 'h', type: 'heading', level: 2, text: [{ text: 'Spring sale' }], padding: box },
        {
          id: 't',
          type: 'text',
          padding: box,
          content: [
            {
              type: 'paragraph',
              children: [
                { text: 'Bold', bold: true },
                { text: ' and ' },
                { text: 'link', href: 'https://example.com/a' },
              ],
            },
            { type: 'list', ordered: true, items: [[{ text: 'One' }], [{ text: 'Two' }]] },
          ],
        },
        {
          id: 'i',
          type: 'image',
          src: 'https://cdn.example.com/hero.png',
          alt: 'Hero',
          width: 300,
          padding: box,
        },
        {
          id: 'b',
          type: 'button',
          label: 'Shop now',
          href: 'https://example.com/shop',
          backgroundColor: '#3b5bdb',
          textColor: '#ffffff',
          padding: box,
        },
        { id: 'd', type: 'divider', color: '#dddddd', padding: box },
        { id: 's', type: 'spacer', height: 24, padding: box },
        {
          id: 'so',
          type: 'social',
          items: [{ network: 'facebook', href: 'https://facebook.com/acme' }],
          padding: box,
        },
        {
          id: 'm',
          type: 'menu',
          items: [
            { label: 'Shop', href: 'https://example.com/s' },
            { label: 'Blog', href: 'https://example.com/b' },
          ],
          padding: box,
        },
        {
          id: 'v',
          type: 'video',
          thumbnailSrc: 'https://cdn.example.com/v.png',
          href: 'https://video.example.com/1',
          alt: 'Demo video',
          padding: box,
        },
        { id: 'x', type: 'html', html: '<p style="color:#ff0000">Custom</p>', padding: box },
      ],
      { preheader: 'Save 20% this week' },
    );
    const r = await renderEmailDocument(doc, { mergeTags: tags, title: 'Spring' });
    expect(r.issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(r.html).toMatch(/^<!doctype html>/i);
    expect(r.html).toContain('<title>Spring</title>');
    expect(r.html).toContain('Save 20% this week');
    for (const s of [
      'Spring sale',
      '<strong>Bold</strong>',
      'href="https://example.com/a"',
      '<ol',
      'hero.png',
      'alt="Hero"',
      'Shop now',
      'href="https://example.com/shop"',
      'facebook.com/acme',
      '>Blog</a>',
      'v.png',
      'color:#ff0000',
    ]) {
      expect(r.html, s).toContain(s);
    }
    // Profile links, not share links.
    expect(r.html).not.toContain('sharer.php');
    // No web fonts are pulled in.
    expect(r.html).not.toContain('fonts.googleapis.com');
    expect(r.html).toMatch(/@media only screen and \(min-width:480px\)/);
    expect(r.sizeBytes).toBe(Buffer.byteLength(r.html));
  });

  it('renders every font in headings, text and buttons', async () => {
    for (const fontFamily of Object.keys(EMAIL_FONTS) as EmailFont[]) {
      const doc = withBlocks(
        [
          {
            id: 'h',
            type: 'heading',
            level: 1,
            text: [{ text: 'Title' }],
            fontFamily,
            padding: box,
          },
          {
            id: 't',
            type: 'text',
            fontFamily,
            content: [{ type: 'paragraph', children: [{ text: 'Body' }] }],
            padding: box,
          },
          {
            id: 'b',
            type: 'button',
            label: 'Go',
            href: 'https://a.example',
            backgroundColor: '#000000',
            textColor: '#ffffff',
            padding: box,
          },
        ],
        { fontFamily, headingFontFamily: fontFamily },
      );
      const r = await renderEmailDocument(doc);
      expect(r.html, fontFamily).toContain(
        EMAIL_FONTS[fontFamily].stack.split(',')[0]!.replace(/'/g, ''),
      );
      expect(r.issues, fontFamily).toEqual([]);
    }
  });

  it('escapes text and attributes so content cannot inject markup', async () => {
    const doc = withBlocks([
      {
        id: 'h',
        type: 'heading',
        level: 1,
        text: [{ text: '<script>alert(1)</script> & "quotes"' }],
        padding: box,
      },
      {
        id: 'i',
        type: 'image',
        src: 'https://x.example/a.png',
        alt: '" onerror="alert(1)',
        padding: box,
      },
      {
        id: 'b',
        type: 'button',
        label: '</mj-button><mj-raw><script>x</script></mj-raw>',
        href: 'https://x.example',
        backgroundColor: '#000000',
        textColor: '#ffffff',
        padding: box,
      },
    ]);
    const r = await renderEmailDocument(doc);
    expect(r.html).not.toMatch(/<script/i);
    expect(r.html).not.toContain('onerror="');
    expect(r.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quotes&quot;');
    expect(r.issues.filter((i) => i.code === 'RENDER_INVALID')).toEqual([]);
  });

  it('sanitises HTML blocks and says what was removed', async () => {
    const doc = withBlocks([
      {
        id: 'x',
        type: 'html',
        padding: box,
        html: '<div onclick="steal()" style="position:absolute;color:#111111;background-image:url(https://t.example/p.gif)">Hi<script>alert(1)</script><a href="javascript:alert(1)">x</a><iframe src="https://evil.example"></iframe><img src="data:image/png;base64,AAAA"><style>p{}</style><a href="{{unsubscribe_url}}">Unsubscribe</a></div>',
      },
    ]);
    const r = await renderEmailDocument(doc, { mergeTags: tags });
    for (const bad of [
      'onclick',
      '<script',
      'javascript:',
      '<iframe',
      'data:image',
      'position:absolute',
      'url(',
      '<style>p{}',
    ]) {
      expect(r.html, bad).not.toContain(bad);
    }
    expect(r.html).toContain('color:#111111');
    expect(
      fillMergeFields(r.html, r.merge, { unsubscribe_url: 'https://u.example/x' }, 'html'),
    ).toContain('href="https://u.example/x"');
    const sanitized = r.issues.find((i) => i.code === 'HTML_SANITIZED')!;
    expect(sanitized.message).toMatch(/<script>.*onclick|onclick.*<script>/);
    expect(sanitized).toMatchObject({ blockId: 'x', severity: 'warning' });
    expect(r.issues.find((i) => i.code === 'HTML_UNSUPPORTED_CSS')!.message).toMatch(
      /position.*background-image|background-image.*position/,
    );
  });

  it('keeps merge tags for personalisation at send time', async () => {
    const r = await renderEmailDocument(emailDocumentSchema.parse(starterDocument()), {
      mergeTags: tags,
    });
    // The author's tags become tokens; filling them gives the personalised email.
    expect(r.html).not.toContain('{{contact.');
    expect(r.merge.fields.map((f) => [f.name, f.context])).toEqual([
      ['contact.first_name', 'text'],
      ['organisation.name', 'text'],
      ['unsubscribe_url', 'url'],
    ]);
    const values = {
      'contact.first_name': 'Ann',
      'organisation.name': 'Acme',
      unsubscribe_url: 'https://mailora.example/u/abc',
    };
    const html = fillMergeFields(r.html, r.merge, values, 'html');
    expect(html).toContain('Hello Ann');
    expect(html).toContain('href="https://mailora.example/u/abc"');
    expect(fillMergeFields(r.html, r.merge, {}, 'html')).toContain('Hello there');
    expect(fillMergeFields(r.text, r.merge, values, 'text')).toContain(
      'Unsubscribe (https://mailora.example/u/abc)',
    );
  });

  it('lays out columns, groups, visibility and full-width rows', () => {
    const base = starterDocument();
    const doc = emailDocumentSchema.parse({
      ...base,
      rows: [
        {
          id: 'r',
          padding: box,
          stackOnMobile: false,
          fullWidth: true,
          visibility: 'desktop',
          backgroundColor: '#eeeeee',
          columns: [
            { id: 'a', width: 30, padding: box, blocks: [] },
            { id: 'b', width: 70, padding: box, blocks: [] },
          ],
        },
        {
          id: 'm',
          padding: box,
          visibility: 'mobile',
          columns: [
            { id: 'c', padding: box, blocks: [] },
            { id: 'd', padding: box, blocks: [] },
            { id: 'e', padding: box, blocks: [] },
          ],
        },
      ],
    });
    const mjml = documentToMjml(doc, new Map());
    expect(mjml).toContain('<mj-group><mj-column width="30%"');
    expect(mjml).toContain('width="70%"');
    expect(mjml).toContain('full-width="full-width"');
    expect(mjml).toContain('css-class="mlr-hide-mobile"');
    expect(mjml).toContain('css-class="mlr-hide-desktop"');
    expect(mjml).toContain('width="33.3333%"');
    // Images without a set width fill narrow screens.
    const img = documentToMjml(
      withBlocks([
        { id: 'i', type: 'image', src: 'https://a.example/x.png', alt: 'x', padding: box },
        {
          id: 'j',
          type: 'image',
          src: 'https://a.example/y.png',
          alt: 'y',
          width: 120,
          padding: box,
        },
      ]),
      new Map(),
    );
    expect(img.match(/fluid-on-mobile="true"/g)).toHaveLength(1);
  });

  it('warns when Gmail would clip the email', async () => {
    // Many short blocks: table markup makes the HTML far larger than the
    // document, which itself stays under the document size cap.
    const base = starterDocument();
    const doc = emailDocumentSchema.parse({
      ...base,
      rows: Array.from({ length: 8 }, (_, r) => ({
        id: `r${r}`,
        padding: box,
        columns: [
          {
            id: `c${r}`,
            padding: box,
            blocks: Array.from({ length: 40 }, (_, i) => ({
              id: `t${r}-${i}`,
              type: 'text',
              padding: box,
              content: [
                {
                  type: 'paragraph',
                  children: [{ text: `${i} ${'lorem ipsum dolor sit amet '.repeat(8)}` }],
                },
              ],
            })),
          },
        ],
      })),
    });
    expect(JSON.stringify(doc).length).toBeLessThan(EMAIL_LIMITS.documentBytes);
    const r = await renderEmailDocument(doc);
    expect(r.sizeBytes).toBeGreaterThan(102 * 1024);
    expect(r.issues.map((i) => i.code)).toContain('SIZE_CLIPPED');
  });
});

describe('documentToText', () => {
  it('builds a readable plain-text version from the document', async () => {
    const blocks: EmailBlock[] = withBlocks([
      { id: 'h', type: 'heading', level: 1, text: [{ text: 'Welcome' }], padding: box },
      {
        id: 't',
        type: 'text',
        padding: box,
        content: [
          {
            type: 'paragraph',
            children: [{ text: 'Read ' }, { text: 'the guide', href: 'https://example.com/g' }],
          },
          { type: 'list', ordered: false, items: [[{ text: 'Fast' }], [{ text: 'Light' }]] },
        ],
      },
      {
        id: 'b',
        type: 'button',
        label: 'Start',
        href: 'https://example.com/start',
        backgroundColor: '#000000',
        textColor: '#ffffff',
        padding: box,
      },
      { id: 'i', type: 'image', src: 'https://x.example/a.png', alt: 'Logo', padding: box },
      { id: 'd', type: 'divider', color: '#cccccc', padding: box },
      {
        id: 'x',
        type: 'html',
        html: '<p>One<br>Two &amp; three</p><script>no()</script>',
        padding: box,
      },
    ]).rows[0]!.columns[0]!.blocks;
    const text = (await renderEmailDocument(withBlocks(blocks))).text;
    expect(text).toBe(
      'Welcome\n\nRead the guide (https://example.com/g)\n\n- Fast\n- Light\n\nStart: https://example.com/start\n\n[Logo]\n\n----------\n\nOne\nTwo & three',
    );
  });
});
