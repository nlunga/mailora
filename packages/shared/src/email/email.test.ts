import { describe, expect, it } from 'vitest';
import {
  contrastRatio,
  emailDocumentSchema,
  findMergeTags,
  hasMalformedMergeTag,
  isSafeHref,
  knownMergeTags,
  lintEmailDocument,
  fillMergeFields,
  isSafeAbsoluteUrl,
  mergeToken,
  personaliseText,
  restoreMergeTags,
  utf8Length,
  type MergeFields,
  type MergeValues,
  starterDocument,
  type EmailDocument,
} from '../index.js';

const box = { top: 0, right: 0, bottom: 0, left: 0 };
const tags = knownMergeTags(['plan']);

function docWith(blocks: unknown[], row: Record<string, unknown> = {}) {
  return emailDocumentSchema.safeParse({
    ...starterDocument(),
    rows: [{ id: 'r', padding: box, columns: [{ id: 'c', padding: box, blocks }], ...row }],
  });
}
const lint = (doc: EmailDocument) => lintEmailDocument(doc, { mergeTags: tags });
const codes = (doc: EmailDocument) => lint(doc).map((i) => i.code);

describe('emailDocumentSchema', () => {
  it('accepts the starter document and fills defaults', () => {
    const parsed = emailDocumentSchema.parse({
      version: 1,
      settings: {},
      rows: [{ id: 'r', padding: box, columns: [{ id: 'c', padding: box, blocks: [] }] }],
    });
    expect(parsed.settings).toMatchObject({ width: 600, fontFamily: 'arial', preheader: '' });
    expect(parsed.rows[0]).toMatchObject({
      stackOnMobile: true,
      visibility: 'all',
      fullWidth: false,
    });
    expect(emailDocumentSchema.safeParse(starterDocument()).success).toBe(true);
  });

  it('rejects unsafe links, sources, colours and fonts', () => {
    const bad = [
      {
        id: 'b',
        type: 'button',
        label: 'x',
        href: 'javascript:alert(1)',
        backgroundColor: '#000000',
        textColor: '#ffffff',
        padding: box,
      },
      {
        id: 'b',
        type: 'button',
        label: 'x',
        href: 'https://a.example/"onclick',
        backgroundColor: '#000000',
        textColor: '#ffffff',
        padding: box,
      },
      {
        id: 'b',
        type: 'button',
        label: 'x',
        href: '',
        backgroundColor: 'red;x:y',
        textColor: '#ffffff',
        padding: box,
      },
      { id: 'i', type: 'image', src: 'data:image/png;base64,AA', alt: '', padding: box },
      { id: 'i', type: 'image', src: '{{contact.email}}', alt: '', padding: box },
      { id: 'h', type: 'heading', level: 1, text: [], fontFamily: 'Comic Sans', padding: box },
      { id: 'h', type: 'heading', level: 4, text: [], padding: box },
      {
        id: 't',
        type: 'text',
        content: [{ type: 'paragraph', children: [{ text: 'a\u0000b' }] }],
        padding: box,
      },
      { id: 'x y', type: 'spacer', height: 10, padding: box },
      { id: 's', type: 'spacer', height: 10, padding: { ...box, top: 500 } },
    ];
    for (const block of bad) expect(docWith([block]).success, JSON.stringify(block)).toBe(false);
  });

  it('refuses documents too large to send in one request', () => {
    const doc = starterDocument();
    const html = (id: string) => ({
      id,
      type: 'html',
      html: 'é'.repeat(10_000),
      padding: doc.rows[0]!.columns[0]!.blocks[0]!.padding,
    });
    const big = {
      ...doc,
      rows: [
        {
          ...doc.rows[0]!,
          columns: [
            {
              ...doc.rows[0]!.columns[0]!,
              blocks: Array.from({ length: 11 }, (_, i) => html(`h${i}`)),
            },
          ],
        },
      ],
    };
    // 11 × 10,000 two-byte characters ≈ 220 KB of UTF-8, though only 110,000 characters.
    const result = emailDocumentSchema.safeParse(big);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toMatch(/too large/);
    big.rows[0]!.columns[0]!.blocks.length = 9;
    expect(emailDocumentSchema.safeParse(big).success).toBe(true);
    expect(utf8Length('aé€😀')).toBe(1 + 2 + 3 + 4);
  });

  it('checks column widths, duplicate ids and limits', () => {
    const col = (id: string, width?: number) => ({
      id,
      padding: box,
      blocks: [],
      ...(width ? { width } : {}),
    });
    const row = (columns: unknown[]) => ({
      ...starterDocument(),
      rows: [{ id: 'r', padding: box, columns }],
    });
    expect(emailDocumentSchema.safeParse(row([col('a', 40), col('b', 60)])).success).toBe(true);
    expect(emailDocumentSchema.safeParse(row([col('a', 40), col('b', 50)])).success).toBe(false);
    expect(emailDocumentSchema.safeParse(row([col('a', 40), col('b')])).success).toBe(false);
    expect(emailDocumentSchema.safeParse(row([col('a'), col('a')])).success).toBe(false);
    expect(
      emailDocumentSchema.safeParse(row([col('a'), col('b'), col('c'), col('d'), col('e')]))
        .success,
    ).toBe(false);
    expect(emailDocumentSchema.safeParse({ ...starterDocument(), version: 2 }).success).toBe(false);
  });
});

describe('links', () => {
  it('allows web, mail and phone links, and a single merge tag', () => {
    for (const ok of [
      '',
      'https://a.example/x?y=1',
      'http://a.example',
      'mailto:a@b.example',
      'tel:+123',
      '{{unsubscribe_url}}',
      '{{contact.website}}',
      '{{contact.website|https://a.example}}',
      'https://a.example/?e={{contact.email}}',
      'https://{{contact.shop}}/x',
    ]) {
      expect(isSafeHref(ok), ok).toBe(true);
    }
    for (const bad of [
      'javascript:alert(1)',
      'JaVaScRiPt:x',
      'data:text/html,x',
      '//evil.example',
      'a.example',
      'https://a.example/ x',
      'https://a"b',
      "https://a'b",
      'https://a<b',
      'vbscript:x',
      // A tag must be the whole link, or follow a scheme.
      '{{contact.website}}/path',
      '{{contact.a}}{{contact.b}}',
      '{{contact.website',
      // A fallback in a whole-link tag must itself be a safe link.
      '{{unsubscribe_url|javascript:alert(1)}}',
      '{{contact.website|data:text/html,x}}',
      '{{contact.website|/relative}}',
    ]) {
      expect(isSafeHref(bad), bad).toBe(false);
    }
  });
});

describe('merge tags', () => {
  it('finds tags and fallbacks, and spots malformed ones', () => {
    expect(findMergeTags('Hi {{ contact.first_name | friend }} {{unsubscribe_url}}')).toEqual([
      { name: 'contact.first_name', fallback: 'friend' },
      { name: 'unsubscribe_url', fallback: null },
    ]);
    expect(hasMalformedMergeTag('Hi {{contact.first_name}}')).toBe(false);
    expect(hasMalformedMergeTag('Hi {{contact.first_name}')).toBe(true);
    expect(hasMalformedMergeTag('Hi {{Contact Name}}')).toBe(true);
    // Fallbacks cannot carry markup characters.
    expect(findMergeTags('{{contact.first_name|" onmouseover=x}}')).toEqual([]);
    expect(findMergeTags('{{contact.first_name|<b>}}')).toEqual([]);
  });

  it('fills tokens for their context', () => {
    const nonce = '0123456789abcdef';
    const merge: MergeFields = {
      nonce,
      fields: [
        { name: 'contact.first_name', fallback: 'there', context: 'text' },
        { name: 'contact.website', fallback: null, context: 'url' },
        { name: 'contact.website', fallback: 'https://fallback.example', context: 'url' },
        { name: 'contact.email', fallback: null, context: 'url-part' },
      ],
    };
    const t = (i: number) => mergeToken(nonce, i);
    const content = `${t(0)}|${t(1)}|${t(2)}|${t(3)}|{{mlr-ffffffffffffffff-0}}|${mergeToken(nonce, 9)}`;
    const fill = (values: MergeValues, format: 'html' | 'text') =>
      fillMergeFields(content, merge, values, format);

    expect(
      fill(
        {
          'contact.first_name': '<b>Ann</b> & "co"',
          'contact.website': 'https://ann.example/?a=1&b=2',
          'contact.email': 'a+b@x.example&admin=1',
        },
        'html',
      ),
    ).toBe(
      '&lt;b&gt;Ann&lt;/b&gt; &amp; &quot;co&quot;|https://ann.example/?a=1&amp;b=2|https://ann.example/?a=1&amp;b=2|a%2Bb%40x.example%26admin%3D1|{{mlr-ffffffffffffffff-0}}|',
    );
    // Unsafe links are dropped (or replaced by a safe fallback); empty values use the fallback.
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', ' https://a.example', '/x']) {
      expect(fill({ 'contact.website': bad }, 'html'), bad).toBe(
        'there||https://fallback.example||{{mlr-ffffffffffffffff-0}}|',
      );
    }
    // Text output keeps characters but not line breaks.
    expect(fill({ 'contact.first_name': 'A\r\nB <c>' }, 'text').split('|')[0]).toBe('A  B <c>');
    expect(() => fillMergeFields('x', { nonce: '.*', fields: [] }, {}, 'html')).toThrow();
    // Values are not scanned again: a value that looks like a token stays literal.
    expect(fill({ 'contact.first_name': t(1) }, 'html').split('|')[0]).toBe(t(1));
  });

  it('restores ordinary merge tags for export, escaping fallbacks in HTML', () => {
    const nonce = '0123456789abcdef';
    const merge: MergeFields = {
      nonce,
      fields: [
        { name: 'contact.first_name', fallback: 'Tom & "Jerry"', context: 'text' },
        { name: 'unsubscribe_url', fallback: null, context: 'url' },
        { name: 'Bad Name', fallback: null, context: 'text' },
        { name: 'contact.last_name', fallback: 'a}}b{{c|d', context: 'text' },
      ],
    };
    const html = `<p>Hi ${mergeToken(nonce, 0)}</p><a href="${mergeToken(nonce, 1)}">x</a>${mergeToken(nonce, 2)}${mergeToken(nonce, 9)}`;
    expect(restoreMergeTags(html, merge, 'html')).toBe(
      '<p>Hi {{contact.first_name|Tom &amp; &quot;Jerry&quot;}}</p><a href="{{unsubscribe_url}}">x</a>',
    );
    expect(restoreMergeTags(`Hi ${mergeToken(nonce, 0)}`, merge, 'text')).toBe(
      'Hi {{contact.first_name|Tom & "Jerry"}}',
    );
    // A fallback can never close the tag early, even if the record were tampered with.
    expect(restoreMergeTags(mergeToken(nonce, 3), merge, 'text')).toBe(
      '{{contact.last_name|abcd}}',
    );
    expect(() => restoreMergeTags('', { nonce: 'x', fields: [] }, 'html')).toThrow();
  });

  it('personalises subject lines without line breaks', () => {
    const v = { 'contact.first_name': 'Ann\r\nBcc: x@evil.example', 'contact.last_name': '' };
    expect(personaliseText('Hi {{contact.first_name}}', v)).toBe('Hi Ann  Bcc: x@evil.example');
    expect(personaliseText('{{contact.last_name|there}} {{contact.plan}}', v)).toBe('there ');
  });

  it('accepts only absolute safe URLs as link values', () => {
    for (const ok of [
      'https://a.example',
      'http://a.example/x?y',
      'mailto:a@b.example',
      'tel:+1',
    ]) {
      expect(isSafeAbsoluteUrl(ok), ok).toBe(true);
    }
    for (const bad of [
      'javascript:x',
      'https://',
      'https:///x',
      'mailto:',
      '//a.example',
      'https://a.example/\u0000',
      'https://a"b',
    ]) {
      expect(isSafeAbsoluteUrl(bad), bad).toBe(false);
    }
  });
});

describe('lintEmailDocument', () => {
  it('reports the starter document’s missing button link and preheader', () => {
    const doc = emailDocumentSchema.parse(starterDocument());
    expect(codes(doc).sort()).toEqual(['LINK_MISSING', 'PREHEADER_MISSING']);
    expect(lint(doc).find((i) => i.code === 'LINK_MISSING')).toMatchObject({
      blockId: 'button-1',
      severity: 'error',
    });
  });

  it('flags missing images, alt text, insecure images and invalid links', () => {
    const r = docWith([
      { id: 'i1', type: 'image', src: '', alt: '', padding: box },
      {
        id: 'i2',
        type: 'image',
        src: 'http://a.example/x.png',
        alt: 'X',
        href: 'https://nodot',
        padding: box,
      },
      {
        id: 't',
        type: 'text',
        content: [{ type: 'paragraph', children: [{ text: 'x', href: '{{contact.first_name}}' }] }],
        padding: box,
      },
    ]);
    const found = codes(r.data!);
    expect(found).toEqual(
      expect.arrayContaining([
        'IMAGE_MISSING',
        'IMAGE_NO_ALT',
        'IMAGE_INSECURE',
        'LINK_INVALID',
        'LINK_MERGE_TAG',
      ]),
    );
  });

  it('flags unknown and malformed merge tags', () => {
    const r = docWith([
      {
        id: 't',
        type: 'text',
        content: [
          {
            type: 'paragraph',
            children: [{ text: '{{contact.plan}} {{contact.nope}} {{contact.first_name}' }],
          },
        ],
        padding: box,
      },
    ]);
    const issues = lint(r.data!);
    expect(issues.filter((i) => i.code === 'MERGE_TAG_UNKNOWN').map((i) => i.message)).toEqual([
      'Unknown merge tag {{contact.nope}}',
    ]);
    expect(issues.map((i) => i.code)).toContain('MERGE_TAG_MALFORMED');
  });

  it('checks contrast against the nearest background', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21);
    expect(contrastRatio('#777777', '#ffffff')).toBeCloseTo(4.48, 1);
    const pale = docWith(
      [
        {
          id: 't',
          type: 'text',
          color: '#cccccc',
          content: [{ type: 'paragraph', children: [{ text: 'faint' }] }],
          padding: box,
        },
        {
          id: 'b',
          type: 'button',
          label: 'Go',
          href: 'https://a.example',
          backgroundColor: '#ffff00',
          textColor: '#ffffff',
          padding: box,
        },
      ],
      { backgroundColor: '#ffffff' },
    );
    expect(
      lint(pale.data!)
        .filter((i) => i.code === 'LOW_CONTRAST')
        .map((i) => i.blockId),
    ).toEqual(['t', 'b']);
    const dark = docWith(
      [
        {
          id: 't',
          type: 'text',
          color: '#cccccc',
          content: [{ type: 'paragraph', children: [{ text: 'fine' }] }],
          padding: box,
        },
      ],
      { backgroundColor: '#111111' },
    );
    expect(codes(dark.data!)).not.toContain('LOW_CONTRAST');
  });

  it('checks alt text, image addresses and the subject for merge tags', () => {
    const r = docWith([
      {
        id: 'i',
        type: 'image',
        src: 'https://a.example/{{contact.nope}}.png',
        alt: 'Hi {{contact.zip}} {{',
        padding: box,
      },
    ]);
    const issues = lintEmailDocument(r.data!, {
      mergeTags: tags,
      subject: 'Hello {{contact.missing}}',
    });
    expect(
      issues
        .filter((i) => i.code === 'MERGE_TAG_UNKNOWN')
        .map((i) => i.message)
        .sort(),
    ).toEqual([
      'Unknown merge tag {{contact.missing}}',
      'Unknown merge tag {{contact.nope}}',
      'Unknown merge tag {{contact.zip}}',
    ]);
    expect(issues.map((i) => i.code)).toContain('MERGE_TAG_MALFORMED');
  });

  it('warns when there is no unsubscribe link', () => {
    const text = (href?: string) =>
      docWith([
        {
          id: 't',
          type: 'text',
          content: [{ type: 'paragraph', children: [{ text: 'Bye', ...(href ? { href } : {}) }] }],
          padding: box,
        },
      ]).data!;
    expect(codes(text())).toContain('UNSUBSCRIBE_MISSING');
    expect(codes(text('{{unsubscribe_url}}'))).not.toContain('UNSUBSCRIBE_MISSING');
    const html = docWith([
      { id: 'x', type: 'html', html: '<a href="{{unsubscribe_url}}">Leave</a>', padding: box },
    ]).data!;
    expect(codes(html)).not.toContain('UNSUBSCRIBE_MISSING');
  });

  it('checks link colour contrast and accepts merge tags in a link host', () => {
    const r = docWith([
      {
        id: 't',
        type: 'text',
        content: [
          { type: 'paragraph', children: [{ text: 'shop', href: 'https://{{contact.shop}}/x' }] },
        ],
        padding: box,
      },
    ]);
    const doc = { ...r.data!, settings: { ...r.data!.settings, linkColor: '#dddddd' } };
    const found = lint(doc);
    expect(found.map((i) => i.code)).not.toContain('LINK_INVALID');
    expect(found.find((i) => i.code === 'LINK_HOST_MERGE_TAG')).toMatchObject({
      severity: 'warning',
    });
    const inPath = docWith([
      {
        id: 't',
        type: 'text',
        content: [
          {
            type: 'paragraph',
            children: [{ text: 'x', href: 'https://a.example/{{contact.shop}}' }],
          },
        ],
        padding: box,
      },
    ]);
    expect(codes(inPath.data!)).not.toContain('LINK_HOST_MERGE_TAG');
    expect(found.find((i) => i.code === 'LOW_CONTRAST')?.message).toMatch(/^Link text/);
  });

  it('reports an empty email', () => {
    expect(codes(docWith([]).data!)).toContain('EMPTY');
  });
});
