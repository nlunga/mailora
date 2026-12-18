import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { textBlockSchema, type TextNode } from '@mailora/shared';
import { ContentView, domToContent, domToInlines, domToPlain } from './rich-text';

function el(html: string): HTMLElement {
  const div = document.createElement('div');
  div.innerHTML = html;
  return div;
}

describe('domToContent', () => {
  it('reads paragraphs, marks, links and lists', () => {
    const content = domToContent(
      el(
        '<p>Hello <b>bold <i>both</i></b> and <a href="https://example.com">a link</a></p>' +
          '<ul><li>One</li><li><u>Two</u></li></ul><ol><li>First</li></ol>',
      ),
    );
    expect(content).toEqual([
      {
        type: 'paragraph',
        children: [
          { text: 'Hello ' },
          { text: 'bold ', bold: true },
          { text: 'both', bold: true, italic: true },
          { text: ' and ' },
          { text: 'a link', href: 'https://example.com' },
        ],
      },
      {
        type: 'list',
        ordered: false,
        items: [[{ text: 'One' }], [{ text: 'Two', underline: true }]],
      },
      { type: 'list', ordered: true, items: [[{ text: 'First' }]] },
    ]);
  });

  it('splits lines at <br> and divs, and drops empty paragraphs', () => {
    expect(domToContent(el('First<br>Second<div>Third</div><div><br></div>'))).toEqual([
      { type: 'paragraph', children: [{ text: 'First' }] },
      { type: 'paragraph', children: [{ text: 'Second' }] },
      { type: 'paragraph', children: [{ text: 'Third' }] },
    ]);
  });

  it('reduces hostile or unknown markup to text, dropping unsafe links', () => {
    const content = domToContent(
      el(
        '<p><a href="javascript:alert(1)">click</a> <img src=x onerror="alert(1)">' +
          '<span style="color:red" onclick="x()">styled</span><script>bad()</script>' +
          '<a href="https://ok.example/&quot;onmouseover=x">quote</a>\u0007\u00a0end</p>',
      ),
    );
    const json = JSON.stringify(content);
    expect(json).not.toMatch(/javascript|onerror|onclick|color:|img|href|<|>/);
    // The link with a quote is unsafe, so only its text is kept.
    expect(content).toEqual([
      { type: 'paragraph', children: [{ text: 'click styledbad()quote  end' }] },
    ]);
    expect(
      textBlockSchema.safeParse({
        id: 'x',
        type: 'text',
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
        content,
      }).success,
    ).toBe(true);
  });
});

describe('domToContent output is always schema-valid for safe links', () => {
  it('drops links with quotes or spaces', () => {
    const content = domToContent(
      el('<a href="https://a.example/x y">s</a><a href=\'https://b.example/"\'>q</a>'),
    );
    expect(content).toEqual([{ type: 'paragraph', children: [{ text: 'sq' }] }]);
  });
});

describe('domToInlines and domToPlain', () => {
  it('keeps headings on one line', () => {
    expect(domToInlines(el('<div>Big <b>news</b></div><div>today</div>'))).toEqual([
      { text: 'Big ' },
      { text: 'news', bold: true },
      { text: ' today' },
    ]);
    expect(domToPlain(el('  Buy<br>\n now\u0000 '), 100)).toBe('Buy now');
    expect(domToPlain(el('x'.repeat(200)), 100)).toHaveLength(100);
  });
});

describe('round trip', () => {
  it('renders the model and reads back the same model', () => {
    const content: TextNode[] = [
      {
        type: 'paragraph',
        children: [
          { text: 'Hi ' },
          { text: '{{contact.first_name|there}}', bold: true },
          { text: ', see ' },
          { text: 'our site', href: 'https://example.com/?a=1&b=2', italic: true },
        ],
      },
      { type: 'list', ordered: true, items: [[{ text: 'a', strike: true }], [{ text: 'b' }]] },
    ];
    const { container } = render(
      <div>
        <ContentView content={content} />
      </div>,
    );
    expect(domToContent(container.firstElementChild as HTMLElement)).toEqual(content);
    // Text is escaped, never parsed as markup.
    expect(
      renderToStaticMarkup(
        <ContentView
          content={[{ type: 'paragraph', children: [{ text: '<img src=x onerror=1>' }] }]}
        />,
      ),
    ).toContain('&lt;img');
  });
});
