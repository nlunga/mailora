/**
 * What the component library offers: single blocks, column layouts and
 * ready-made sections (header, product, coupon, footer…). Sections are rows
 * of ordinary blocks, so they need no special rendering and stay fully
 * editable after they are added.
 */
import {
  box,
  type EmailBlock,
  type EmailBlockType,
  type EmailColumn,
  type EmailRow,
  type EmailSettings,
} from '@mailora/shared';
import { newId } from './model';

export const BLOCK_LABELS: Record<EmailBlockType, string> = {
  heading: 'Heading',
  text: 'Text',
  image: 'Image',
  button: 'Button',
  divider: 'Divider',
  spacer: 'Spacer',
  social: 'Social links',
  menu: 'Navigation',
  video: 'Video',
  html: 'HTML',
  rss: 'RSS posts',
};

export const BLOCK_HINTS: Record<EmailBlockType, string> = {
  heading: 'A title or subheading',
  text: 'Paragraphs, lists and links',
  image: 'A picture, optionally linked',
  button: 'A call to action',
  divider: 'A horizontal line',
  spacer: 'Empty vertical space',
  social: 'Icons linking to your profiles',
  menu: 'A row of links',
  video: 'A thumbnail linking to a video',
  html: 'Your own markup (sanitised)',
  rss: 'The feed’s new posts, in each issue',
};

const pad = () => box(10, 25);

/** A new block of `type`, styled from the email's settings. */
export function createBlock(
  type: EmailBlockType,
  taken: Set<string>,
  settings: EmailSettings,
): EmailBlock {
  const id = newId(taken);
  switch (type) {
    case 'heading':
      return {
        id,
        type,
        level: 2,
        text: [{ text: 'Your heading' }],
        align: 'left',
        padding: pad(),
      };
    case 'text':
      return {
        id,
        type,
        content: [{ type: 'paragraph', children: [{ text: 'Write something here.' }] }],
        align: 'left',
        padding: pad(),
      };
    case 'image':
      return { id, type, src: '', alt: '', align: 'center', borderRadius: 0, padding: pad() };
    case 'button':
      return {
        id,
        type,
        label: 'Click here',
        href: '',
        align: 'center',
        backgroundColor: settings.linkColor,
        textColor: '#ffffff',
        borderRadius: 4,
        fontSize: 16,
        fontWeight: 600,
        paddingX: 24,
        paddingY: 12,
        fullWidth: false,
        padding: pad(),
      };
    case 'divider':
      return {
        id,
        type,
        color: '#dfe3ea',
        thickness: 1,
        style: 'solid',
        width: 100,
        align: 'center',
        padding: pad(),
      };
    case 'spacer':
      return { id, type, height: 24, padding: box(0) };
    case 'social':
      return {
        id,
        type,
        items: [
          { network: 'facebook', href: '' },
          { network: 'instagram', href: '' },
          { network: 'linkedin', href: '' },
        ],
        align: 'center',
        iconSize: 24,
        padding: pad(),
      };
    case 'menu':
      return {
        id,
        type,
        items: [
          { label: 'Shop', href: '' },
          { label: 'About', href: '' },
          { label: 'Contact', href: '' },
        ],
        align: 'center',
        padding: pad(),
      };
    case 'video':
      return { id, type, thumbnailSrc: '', href: '', alt: '', align: 'center', padding: pad() };
    case 'html':
      return { id, type, html: '<p>Your HTML here</p>', padding: pad() };
    case 'rss':
      return {
        id,
        type,
        showSummary: true,
        buttonLabel: 'Read more',
        buttonColor: settings.linkColor,
        buttonTextColor: '#ffffff',
        padding: pad(),
      };
  }
}

function column(taken: Set<string>, blocks: EmailBlock[], width?: number): EmailColumn {
  return {
    id: newId(taken, 'c'),
    padding: box(0),
    verticalAlign: 'top',
    blocks,
    ...(width === undefined ? {} : { width }),
  };
}

function row(taken: Set<string>, columns: EmailColumn[], extra: Partial<EmailRow> = {}): EmailRow {
  return {
    id: newId(taken, 'r'),
    columns,
    fullWidth: false,
    padding: box(10, 0),
    stackOnMobile: true,
    visibility: 'all',
    ...extra,
  };
}

/** Column layouts offered in the library: equal columns or set percentages. */
export const LAYOUTS: Array<{ key: string; label: string; widths: number[] | number }> = [
  { key: '1', label: 'One column', widths: 1 },
  { key: '2', label: 'Two columns', widths: 2 },
  { key: '3', label: 'Three columns', widths: 3 },
  { key: '4', label: 'Four columns', widths: 4 },
  { key: '33-67', label: 'Narrow and wide', widths: [33, 67] },
  { key: '67-33', label: 'Wide and narrow', widths: [67, 33] },
];

export function createLayoutRow(widths: number[] | number, taken: Set<string>): EmailRow {
  const list = typeof widths === 'number' ? Array<undefined>(widths).fill(undefined) : widths;
  return row(
    taken,
    list.map((w) => column(taken, [], w)),
  );
}

export type SectionKey =
  | 'header'
  | 'hero'
  | 'imageText'
  | 'product'
  | 'products'
  | 'promotion'
  | 'coupon'
  | 'cta'
  | 'testimonial'
  | 'footer';

export const SECTIONS: Array<{ key: SectionKey; label: string; hint: string }> = [
  { key: 'header', label: 'Header', hint: 'Logo and navigation' },
  { key: 'hero', label: 'Hero', hint: 'Large image, headline and button' },
  { key: 'imageText', label: 'Image and text', hint: 'Picture beside a paragraph' },
  { key: 'product', label: 'Product', hint: 'Image, name, price and button' },
  { key: 'products', label: 'Product grid', hint: 'Three products side by side' },
  { key: 'promotion', label: 'Promotion', hint: 'Coloured banner with an offer' },
  { key: 'coupon', label: 'Coupon', hint: 'A discount code to copy' },
  { key: 'cta', label: 'Call to action', hint: 'Headline and a button' },
  { key: 'testimonial', label: 'Testimonial', hint: 'A customer quote' },
  { key: 'footer', label: 'Footer', hint: 'Social links, address and unsubscribe' },
];

function text(
  id: string,
  value: string,
  extra: Partial<Extract<EmailBlock, { type: 'text' }>> = {},
) {
  return {
    id,
    type: 'text' as const,
    content: [{ type: 'paragraph' as const, children: [{ text: value }] }],
    align: 'left' as const,
    padding: pad(),
    ...extra,
  };
}

/** A ready-made section, as a row of ordinary blocks with fresh ids. */
export function createSection(
  key: SectionKey,
  taken: Set<string>,
  settings: EmailSettings,
): EmailRow {
  const block = (type: EmailBlockType) => createBlock(type, taken, settings);
  const id = () => newId(taken);
  const heading = (value: string, level: 1 | 2 | 3, align: 'left' | 'center' = 'left') => ({
    ...(block('heading') as Extract<EmailBlock, { type: 'heading' }>),
    text: [{ text: value }],
    level,
    align,
  });
  const button = (label: string, align: 'left' | 'center' = 'left') => ({
    ...(block('button') as Extract<EmailBlock, { type: 'button' }>),
    label,
    align,
  });
  const image = (alt: string, width?: number) => ({
    ...(block('image') as Extract<EmailBlock, { type: 'image' }>),
    alt,
    ...(width === undefined ? {} : { width }),
  });
  const product = (name: string) => [
    image(name),
    heading(name, 3, 'center'),
    text(id(), '$49.00', { align: 'center' }),
    button('Buy now', 'center'),
  ];

  switch (key) {
    case 'header':
      return row(
        taken,
        [
          column(taken, [{ ...image('Company logo', 140), align: 'left', brandLogo: true }], 40),
          column(
            taken,
            [{ ...(block('menu') as Extract<EmailBlock, { type: 'menu' }>), align: 'right' }],
            60,
          ),
        ],
        { name: 'Header', stackOnMobile: false },
      );
    case 'hero':
      return row(
        taken,
        [
          column(taken, [
            image('Hero image'),
            heading('A headline that matters', 1, 'center'),
            text(id(), 'One or two sentences about why this email is worth reading.', {
              align: 'center',
            }),
            button('Find out more', 'center'),
          ]),
        ],
        { name: 'Hero' },
      );
    case 'imageText':
      return row(
        taken,
        [
          column(taken, [image('Feature image')], 50),
          column(
            taken,
            [
              heading('Feature title', 2),
              text(id(), 'Describe the feature in a sentence or two.'),
              button('Learn more'),
            ],
            50,
          ),
        ],
        { name: 'Image and text' },
      );
    case 'product':
      return row(
        taken,
        [
          column(taken, [image('Product photo')], 50),
          column(
            taken,
            [
              heading('Product name', 2),
              text(id(), 'A short description of the product.'),
              text(id(), '$49.00', { fontSize: 20 }),
              button('Buy now'),
            ],
            50,
          ),
        ],
        { name: 'Product' },
      );
    case 'products':
      return row(
        taken,
        [
          column(taken, product('Product one')),
          column(taken, product('Product two')),
          column(taken, product('Product three')),
        ],
        { name: 'Product grid' },
      );
    case 'promotion':
      return row(
        taken,
        [
          column(taken, [
            { ...heading('Save 20% this week', 1, 'center'), color: '#ffffff' },
            text(id(), 'On everything in store, until Sunday.', {
              align: 'center',
              color: '#ffffff',
            }),
            {
              ...button('Shop the sale', 'center'),
              backgroundColor: '#ffffff',
              textColor: settings.linkColor,
            },
          ]),
        ],
        { name: 'Promotion', backgroundColor: settings.linkColor, padding: box(24, 0) },
      );
    case 'coupon':
      return row(
        taken,
        [
          column(taken, [
            text(id(), 'Your discount code', { align: 'center', fontSize: 14, color: '#4d5668' }),
            {
              ...heading('WELCOME20', 2, 'center'),
              letterSpacing: 4,
              fontFamily: 'courier',
            },
            text(id(), 'Enter it at checkout. Valid until the end of the month.', {
              align: 'center',
              fontSize: 13,
              color: '#4d5668',
            }),
          ]),
        ],
        { name: 'Coupon', backgroundColor: '#f7f8fa', padding: box(20, 0) },
      );
    case 'cta':
      return row(
        taken,
        [
          column(taken, [
            heading('Ready to get started?', 2, 'center'),
            button('Get started', 'center'),
          ]),
        ],
        { name: 'Call to action', padding: box(20, 0) },
      );
    case 'testimonial':
      return row(
        taken,
        [
          column(taken, [
            text(id(), '“This changed how we work. I recommend it to everyone.”', {
              align: 'center',
              fontSize: 18,
            }),
            text(id(), 'Alex Smith, Example Co.', {
              align: 'center',
              fontSize: 14,
              color: '#6b7588',
            }),
          ]),
        ],
        { name: 'Testimonial', padding: box(20, 0) },
      );
    case 'footer':
      return row(
        taken,
        [
          column(taken, [
            block('social'),
            {
              id: id(),
              type: 'text',
              content: [
                {
                  type: 'paragraph',
                  children: [{ text: '{{organisation.name}}' }],
                },
                {
                  type: 'paragraph',
                  children: [
                    { text: 'You are receiving this because you subscribed. ' },
                    { text: 'Unsubscribe', href: '{{unsubscribe_url}}' },
                  ],
                },
              ],
              align: 'center',
              color: '#616e7c',
              fontSize: 12,
              padding: pad(),
            },
          ]),
        ],
        { name: 'Footer' },
      );
  }
}
