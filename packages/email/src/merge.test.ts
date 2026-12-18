import { describe, expect, it } from 'vitest';
import { parse, type DefaultTreeAdapterMap } from 'parse5';
import {
  emailDocumentSchema,
  fillMergeFields,
  knownMergeTags,
  starterDocument,
  type MergeValues,
} from '@mailora/shared';
import { renderEmailDocument } from './render.js';
import { MAX_HTML_DEPTH, sanitizeHtmlBlock, htmlToText } from './sanitize.js';
import { decodeEntities } from './merge.js';
import { documentToMjml } from './to-mjml.js';

type Node = DefaultTreeAdapterMap['node'];
const box = { top: 0, right: 0, bottom: 0, left: 0 };

function withBlocks(blocks: unknown[]) {
  return emailDocumentSchema.parse({
    ...starterDocument(),
    rows: [{ id: 'r', padding: box, columns: [{ id: 'c', padding: box, blocks }] }],
  });
}

/** Every element's attributes, as a browser would parse the document. */
function attributes(html: string): { tag: string; name: string; value: string }[] {
  const out: { tag: string; name: string; value: string }[] = [];
  const walk = (node: Node) => {
    if ('attrs' in node) {
      for (const a of node.attrs) out.push({ tag: node.nodeName, name: a.name, value: a.value });
    }
    if ('childNodes' in node) node.childNodes.forEach(walk);
    if ('content' in node && node.content) walk(node.content as Node);
  };
  walk(parse(html) as Node);
  return out;
}

/** No event handlers, scripts, or links and sources outside http(s)/mailto/tel. */
function expectInert(html: string) {
  for (const a of attributes(html)) {
    expect(a.name, `${a.tag} ${a.name}`).not.toMatch(/^on/i);
    if (a.name === 'href' || a.name === 'src') {
      expect(a.value, `${a.tag} ${a.name}`).toMatch(/^(https?:\/\/|mailto:|tel:|#|$)/i);
    }
    if (a.name === 'style') expect(a.value).not.toMatch(/url\s*\(|expression/i);
  }
  expect(html).not.toMatch(/<script/i);
}

const hostile: MergeValues = {
  'contact.first_name': '"><img src=x onerror=alert(1)>',
  'contact.website': 'javascript:alert(document.cookie)',
  'contact.email': 'a@b.example" onmouseover="alert(1)',
  unsubscribe_url: 'javascript:alert(1)',
};

async function renderAndFill(blocks: unknown[], values: MergeValues = hostile) {
  const r = await renderEmailDocument(withBlocks(blocks), {
    mergeTags: knownMergeTags(['website']),
  });
  return {
    r,
    html: fillMergeFields(r.html, r.merge, values, 'html'),
    text: fillMergeFields(r.text, r.merge, values, 'text'),
  };
}

describe('merge tags cannot inject markup (review P1)', () => {
  it('a tag spanning markup in an HTML block stays inert', async () => {
    const { html } = await renderAndFill([
      {
        id: 'x',
        type: 'html',
        padding: box,
        html: '<a title="{{contact.first_name|" href="https://x.com/">}}</a><b title=" onmouseover=alert(1) ">x</b>',
      },
    ]);
    expectInert(html);
    for (const values of [{}, { 'contact.first_name': 'Ann' }]) {
      const again = await renderAndFill(
        [
          {
            id: 'x',
            type: 'html',
            padding: box,
            html: '<a title="{{contact.first_name|" href="https://x.com/">}}</a><b title=" onmouseover=alert(1) ">x</b>',
          },
        ],
        values,
      );
      expectInert(again.html);
    }
  });

  it('a tag split across structured inlines stays inert', async () => {
    const { html } = await renderAndFill([
      {
        id: 't',
        type: 'text',
        padding: box,
        content: [
          {
            type: 'paragraph',
            children: [
              { text: 'a', href: 'https://a.example/{{contact.first_name' },
              { text: '}}' },
              { text: 'b', href: 'https://x/onmouseover=alert(1)//' },
            ],
          },
        ],
      },
    ]);
    expectInert(html);
  });

  it('contact values in links cannot become javascript: or data: URLs', async () => {
    const { html, text } = await renderAndFill([
      {
        id: 'b',
        type: 'button',
        label: 'Visit',
        href: '{{contact.website}}',
        backgroundColor: '#000000',
        textColor: '#ffffff',
        padding: box,
      },
      {
        id: 'i',
        type: 'image',
        src: 'https://cdn.example/{{contact.email}}.png',
        alt: '{{contact.first_name}}',
        href: '{{unsubscribe_url}}',
        padding: box,
      },
      {
        id: 'x',
        type: 'html',
        padding: box,
        html: '<a href="{{contact.website}}">x</a><img src="{{contact.website}}" alt="y"><a href="https://a.example/?e={{contact.email}}">z</a>',
      },
    ]);
    expectInert(html);
    expect(html).not.toContain('javascript');
    expect(text).not.toContain('javascript');
    // The value inside a URL is percent-encoded, so it cannot add parameters or break out.
    expect(html).toContain('https://cdn.example/a%40b.example%22%20onmouseover%3D%22alert(1).png');
    expect(html).toContain('?e=a%40b.example%22%20onmouseover%3D%22alert(1)');
    // Text values are escaped.
    expect(html).toContain('alt="&quot;&gt;&lt;img src=x onerror=alert(1)&gt;"');
  });

  it('a safe contact link is used as given', async () => {
    const { html } = await renderAndFill(
      [
        {
          id: 'b',
          type: 'button',
          label: 'Visit',
          href: '{{contact.website}}',
          backgroundColor: '#000000',
          textColor: '#ffffff',
          padding: box,
        },
      ],
      { 'contact.website': 'https://ann.example/shop?a=1&b=2' },
    );
    expect(html).toContain('href="https://ann.example/shop?a=1&amp;b=2"');
  });

  it('tags in other HTML attributes, or as a whole image source, are removed and reported', async () => {
    const { r, html } = await renderAndFill([
      {
        id: 'x',
        type: 'html',
        padding: box,
        html: '<p title="{{contact.first_name}}" style="color:#111111">Hi</p><img src="{{contact.website}}" alt="a">',
      },
    ]);
    expect(r.html).not.toMatch(/title="[^"]*\{\{/);
    expect(r.html).not.toMatch(/src="[^"]*mlr-/);
    expect(r.issues.map((i) => i.code)).toContain('MERGE_TAG_DROPPED');
    expectInert(html);
  });

  it('text typed to look like a token is not filled', async () => {
    const { r } = await renderAndFill([
      {
        id: 't',
        type: 'text',
        padding: box,
        content: [
          {
            type: 'paragraph',
            children: [{ text: '{{mlr-0123456789abcdef-0}} {{contact.first_name}}' }],
          },
        ],
      },
    ]);
    const filled = fillMergeFields(r.html, r.merge, { 'contact.first_name': 'Ann' }, 'html');
    expect(filled).toContain('{{mlr-0123456789abcdef-0}} Ann');
  });

  it('fills merge tags in the plain text of HTML blocks', async () => {
    const { text } = await renderAndFill(
      [{ id: 'x', type: 'html', padding: box, html: '<p>Hi {{contact.first_name|there}}</p>' }],
      { 'contact.first_name': 'Ann' },
    );
    expect(text).toBe('Hi Ann');
  });

  it('refuses an unvalidated link before it reaches the markup', async () => {
    const doc = withBlocks([
      {
        id: 'b',
        type: 'button',
        label: 'Go',
        href: 'https://a.example',
        backgroundColor: '#000000',
        textColor: '#ffffff',
        padding: box,
      },
    ]);
    const block = doc.rows[0]!.columns[0]!.blocks[0]!;
    if (block.type === 'button') block.href = 'javascript:alert(1)';
    await expect(renderEmailDocument(doc)).rejects.toThrow();
  });

  it('the compiler refuses a colour that is not #rrggbb, even unvalidated', () => {
    const doc = withBlocks([]);
    const bad = { ...doc, settings: { ...doc.settings, linkColor: 'red;}</mj-style>' } };
    expect(() => documentToMjml(bad, new Map())).toThrow('Invalid colour');
  });

  it('refuses an unvalidated document', async () => {
    const doc = withBlocks([]);
    const bad = {
      ...doc,
      settings: {
        ...doc.settings,
        linkColor: 'red}</mj-style><mj-raw><script>alert(1)</script></mj-raw>',
      },
    };
    await expect(renderEmailDocument(bad)).rejects.toThrow();
  });
});

describe('HTML blocks are checked as sanitised (re-review P4)', () => {
  it('reports merge tags that only appear once entities are decoded', async () => {
    const { r } = await renderAndFill([
      {
        id: 'x',
        type: 'html',
        padding: box,
        html: '<p>&#123;&#123;contact.secret&#125;&#125;</p>',
      },
    ]);
    expect(r.issues.find((i) => i.code === 'MERGE_TAG_UNKNOWN')).toMatchObject({
      message: 'Unknown merge tag {{contact.secret}}',
      blockId: 'x',
    });
  });

  it('reports tags that sanitising turns into literal text', async () => {
    const { r, html } = await renderAndFill(
      [
        {
          id: 'x',
          type: 'html',
          padding: box,
          html: '<p>Hi {{contact.first_name|&quot;pal&quot;}}</p>',
        },
      ],
      {},
    );
    expect(html).toContain('{{contact.first_name|');
    expect(r.issues.filter((i) => i.code === 'MERGE_TAG_MALFORMED')).toHaveLength(1);
  });

  it('limits the elements across all HTML blocks', async () => {
    const block = (i: number) => ({
      id: `h${i}`,
      type: 'html',
      padding: box,
      html: '<p>a</p>'.repeat(1000),
    });
    const { r } = await renderAndFill([block(0), block(1)]);
    expect(r.issues.filter((i) => i.code === 'HTML_TOO_LARGE').map((i) => i.blockId)).toEqual([
      'h1',
    ]);
  });
});

describe('sanitiser hardening (review P3/P4)', () => {
  it('drops HTML nested deeper than the limit', async () => {
    const deep = '<div>'.repeat(MAX_HTML_DEPTH + 1) + 'x' + '</div>'.repeat(MAX_HTML_DEPTH + 1);
    expect(sanitizeHtmlBlock(deep)).toMatchObject({ html: '', tooDeep: true });
    const ok = '<div>'.repeat(MAX_HTML_DEPTH) + 'x' + '</div>'.repeat(MAX_HTML_DEPTH);
    expect(sanitizeHtmlBlock(ok).tooDeep).toBe(false);
    const { r } = await renderAndFill([{ id: 'x', type: 'html', padding: box, html: deep }]);
    expect(r.issues.find((i) => i.code === 'HTML_TOO_DEEP')).toMatchObject({
      severity: 'error',
      blockId: 'x',
    });
  });

  it('checks every line of a CSS value', () => {
    const out = sanitizeHtmlBlock('<p style="font-family:x\nurl(https://t.example/p)">a</p>').html;
    expect(out).not.toContain('url(');
  });

  it('bounds image dimensions', () => {
    expect(
      sanitizeHtmlBlock('<img src="https://a.example/x.png" width="99999999" height="50%" alt="">')
        .html,
    ).toBe('<img src="https://a.example/x.png" alt="" height="50%" />');
    expect(
      sanitizeHtmlBlock('<img src="https://a.example/x.png" width="1200" height="80" alt="">').html,
    ).toContain('width="800"');
  });

  it('builds plain text from sanitised HTML, decoding once', () => {
    expect(
      htmlToText(
        sanitizeHtmlBlock('<p>&amp;lt;b&amp;gt; &amp; more</p><script>hidden()</script>').html,
      ),
    ).toBe('&lt;b&gt; & more');
    expect(decodeEntities('&amp;amp; &#60; &#x3e; &bogus;')).toBe('&amp; < > &bogus;');
  });
});
