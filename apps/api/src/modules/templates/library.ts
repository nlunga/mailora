/**
 * Built-in templates (brief §10): one per category, served by the API so they
 * cost the web bundle nothing. They are typographic and colour-led, so they
 * look finished without stock images; image blocks are left empty for the
 * organisation's own pictures, and links are left empty for its own pages
 * (the design checks list both). Every template is validated against the
 * document schema when this module loads.
 */
import {
  EMAIL_DOCUMENT_VERSION,
  emailDocumentSchema,
  type EmailDocument,
  type EmailDocumentInput,
  type LibraryTemplate,
  type TemplateCategory,
} from '@mailora/shared';

type RowInput = EmailDocumentInput['rows'][number];
type BlockInput = RowInput['columns'][number]['blocks'][number];
type Settings = EmailDocumentInput['settings'];
type Inline = { text: string; bold?: boolean; italic?: boolean; href?: string };

const pad = (y: number, x = 25) => ({ top: y, right: x, bottom: y, left: x });
const none = pad(0, 0);

/** Builds one template's blocks with ids unique within it. */
function kit(prefix: string) {
  let n = 0;
  const id = (kind: string) => `${prefix}-${kind}-${++n}`;
  const inl = (value: string | Inline[]): Inline[] =>
    typeof value === 'string' ? [{ text: value }] : value;

  return {
    heading: (
      text: string | Inline[],
      o: { level?: 1 | 2 | 3; align?: 'left' | 'center'; color?: string; size?: number } = {},
    ): BlockInput => ({
      id: id('h'),
      type: 'heading',
      level: o.level ?? 1,
      text: inl(text),
      align: o.align ?? 'left',
      ...(o.color && { color: o.color }),
      ...(o.size && { fontSize: o.size }),
      padding: pad(8),
    }),
    text: (
      paragraphs: Array<string | Inline[]>,
      o: { align?: 'left' | 'center'; color?: string; size?: number; py?: number } = {},
    ): BlockInput => ({
      id: id('t'),
      type: 'text',
      content: paragraphs.map((p) => ({ type: 'paragraph' as const, children: inl(p) })),
      align: o.align ?? 'left',
      ...(o.color && { color: o.color }),
      ...(o.size && { fontSize: o.size }),
      padding: pad(o.py ?? 8),
    }),
    list: (items: string[], o: { ordered?: boolean; color?: string } = {}): BlockInput => ({
      id: id('l'),
      type: 'text',
      content: [{ type: 'list', ordered: o.ordered ?? false, items: items.map((i) => inl(i)) }],
      align: 'left',
      ...(o.color && { color: o.color }),
      padding: pad(4),
    }),
    button: (
      label: string,
      bg: string,
      fg: string,
      o: { align?: 'left' | 'center'; radius?: number; full?: boolean } = {},
    ): BlockInput => ({
      id: id('b'),
      type: 'button',
      label,
      href: '',
      align: o.align ?? 'left',
      backgroundColor: bg,
      textColor: fg,
      borderRadius: o.radius ?? 4,
      fullWidth: o.full ?? false,
      padding: pad(12),
    }),
    image: (alt: string, o: { width?: number; logo?: boolean } = {}): BlockInput => ({
      id: id('i'),
      type: 'image',
      src: '',
      alt,
      ...(o.width && { width: o.width }),
      ...(o.logo && { brandLogo: true }),
      padding: pad(8),
    }),
    divider: (color: string, py = 8): BlockInput => ({
      id: id('d'),
      type: 'divider',
      color,
      padding: pad(py),
    }),
    spacer: (height: number): BlockInput => ({
      id: id('s'),
      type: 'spacer',
      height,
      padding: none,
    }),
    menu: (labels: string[], color: string): BlockInput => ({
      id: id('m'),
      type: 'menu',
      items: labels.map((label) => ({ label, href: '' })),
      color,
      fontSize: 14,
      padding: pad(8),
    }),
    row: (
      columns: BlockInput[][],
      o: { bg?: string; py?: number; name?: string; widths?: number[]; full?: boolean } = {},
    ): RowInput => ({
      id: id('row'),
      ...(o.name && { name: o.name }),
      columns: columns.map((blocks, i) => ({
        id: id('col'),
        padding: none,
        ...(o.widths && { width: o.widths[i] }),
        blocks,
      })),
      ...(o.bg && { backgroundColor: o.bg }),
      ...(o.full && { fullWidth: true }),
      padding: pad(o.py ?? 16, 0),
    }),
    footer: (muted: string, bg?: string): RowInput => ({
      id: id('row'),
      name: 'Footer',
      columns: [
        {
          id: id('col'),
          padding: none,
          blocks: [
            {
              id: id('t'),
              type: 'text',
              content: [
                {
                  type: 'paragraph',
                  children: [{ text: 'You are receiving this email from {{organisation.name}}.' }],
                },
                {
                  type: 'paragraph',
                  children: [{ text: 'Unsubscribe', href: '{{unsubscribe_url}}' }],
                },
              ],
              align: 'center',
              color: muted,
              fontSize: 12,
              padding: pad(8),
            },
          ],
        },
      ],
      ...(bg && { backgroundColor: bg }),
      padding: pad(16, 0),
    }),
  };
}

function settings(s: Partial<Settings> & { preheader: string }): Settings {
  return {
    width: 600,
    backgroundColor: '#f4f5f7',
    contentBackgroundColor: '#ffffff',
    fontFamily: 'arial',
    fontSize: 16,
    lineHeight: 1.5,
    textColor: '#1f2933',
    linkColor: '#3b5bdb',
    ...s,
  };
}

interface Definition {
  key: string;
  name: string;
  category: TemplateCategory;
  description: string;
  build: () => EmailDocumentInput;
}

const DEFINITIONS: Definition[] = [
  {
    key: 'monthly-newsletter',
    name: 'Monthly newsletter',
    category: 'newsletter',
    description: 'A masthead, a lead story and two short articles side by side.',
    build: () => {
      const k = kit('nl');
      return {
        version: EMAIL_DOCUMENT_VERSION,
        settings: settings({
          preheader: 'This month: our lead story and two short reads.',
          fontFamily: 'georgia',
          headingFontFamily: 'georgia',
          textColor: '#22313f',
          linkColor: '#1d4ed8',
        }),
        rows: [
          k.row(
            [
              [
                k.text([[{ text: 'THE MONTHLY', bold: true }]], {
                  align: 'center',
                  color: '#ffffff',
                  size: 13,
                }),
                k.heading('{{organisation.name}} Notes', { align: 'center', color: '#ffffff' }),
              ],
            ],
            { bg: '#1e293b', py: 28, name: 'Masthead' },
          ),
          k.row(
            [
              [
                k.image('Lead story picture'),
                k.heading('The lead story headline goes here', { level: 2 }),
                k.text([
                  'Open with the single most interesting thing you did this month. Two or three sentences are enough to make people want the rest.',
                ]),
                k.button('Read the full story', '#1d4ed8', '#ffffff'),
              ],
            ],
            { name: 'Lead story', py: 24 },
          ),
          k.row([[k.divider('#e2e8f0', 4)]], { py: 0 }),
          k.row(
            [
              [
                k.heading('A second article', { level: 3 }),
                k.text(['A short summary that gives the gist in a couple of lines.']),
                k.text([[{ text: 'Read more →', href: '' }]]),
              ],
              [
                k.heading('A third article', { level: 3 }),
                k.text(['Another short summary. Keep both columns about the same length.']),
                k.text([[{ text: 'Read more →', href: '' }]]),
              ],
            ],
            { name: 'Two articles', py: 16 },
          ),
          k.footer('#64748b', '#f8fafc'),
        ],
      };
    },
  },
  {
    key: 'big-announcement',
    name: 'Big announcement',
    category: 'announcement',
    description: 'One bold message, a short explanation and a single call to action.',
    build: () => {
      const k = kit('an');
      return {
        version: EMAIL_DOCUMENT_VERSION,
        settings: settings({
          preheader: 'We have some news to share.',
          fontFamily: 'helvetica',
          textColor: '#1f2933',
          linkColor: '#7c3aed',
        }),
        rows: [
          k.row([[k.image('Logo', { width: 140, logo: true })]], { py: 16, name: 'Logo' }),
          k.row(
            [
              [
                k.text([[{ text: 'ANNOUNCEMENT', bold: true }]], {
                  align: 'center',
                  color: '#ede9fe',
                  size: 13,
                }),
                k.heading('Something new is here', { align: 'center', color: '#ffffff', size: 36 }),
                k.text(['Say what changed and why it matters to the reader, in one sentence.'], {
                  align: 'center',
                  color: '#f5f3ff',
                }),
                k.button('Find out more', '#ffffff', '#5b21b6', { align: 'center', radius: 24 }),
              ],
            ],
            { bg: '#5b21b6', py: 40, name: 'Announcement' },
          ),
          k.row(
            [
              [
                k.heading('What this means for you', { level: 2 }),
                k.list([
                  'The first benefit, in plain words',
                  'The second benefit',
                  'Anything people need to do (or that they need to do nothing)',
                ]),
                k.text(['Questions? Just reply to this email.']),
              ],
            ],
            { py: 24, name: 'Details' },
          ),
          k.footer('#616e7c'),
        ],
      };
    },
  },
  {
    key: 'seasonal-sale',
    name: 'Sale promotion',
    category: 'promotion',
    description: 'A headline offer with a discount code, end date and button.',
    build: () => {
      const k = kit('pr');
      return {
        version: EMAIL_DOCUMENT_VERSION,
        settings: settings({
          preheader: 'Our sale ends soon. Here is your code.',
          backgroundColor: '#fff7ed',
          fontFamily: 'trebuchet',
          textColor: '#431407',
          linkColor: '#c2410c',
        }),
        rows: [
          k.row(
            [
              [
                k.heading('25% off everything', { align: 'center', color: '#ffffff', size: 40 }),
                k.text(['For three days only. No minimum spend.'], {
                  align: 'center',
                  color: '#ffedd5',
                }),
              ],
            ],
            { bg: '#c2410c', py: 36, name: 'Offer' },
          ),
          k.row(
            [
              [
                k.text(['Use this code at checkout:'], { align: 'center' }),
                k.heading('SAVE25', { align: 'center', level: 2, color: '#c2410c', size: 32 }),
                k.text([[{ text: 'Ends Sunday at midnight.', italic: true }]], {
                  align: 'center',
                  color: '#7c2d12',
                  size: 14,
                }),
                k.button('Shop the sale', '#c2410c', '#ffffff', { align: 'center', radius: 6 }),
              ],
            ],
            { py: 28, name: 'Coupon' },
          ),
          k.footer('#7c2d12', '#ffedd5'),
        ],
      };
    },
  },
  {
    key: 'product-launch',
    name: 'Product launch',
    category: 'product_launch',
    description: 'Introduce a new product with a picture, three highlights and a button.',
    build: () => {
      const k = kit('pl');
      return {
        version: EMAIL_DOCUMENT_VERSION,
        settings: settings({
          preheader: 'Meet our newest product.',
          backgroundColor: '#0f172a',
          contentBackgroundColor: '#ffffff',
          fontFamily: 'system',
          textColor: '#0f172a',
          linkColor: '#0e7490',
        }),
        rows: [
          k.row(
            [
              [
                k.text([[{ text: 'INTRODUCING', bold: true }]], {
                  align: 'center',
                  color: '#0e7490',
                  size: 13,
                }),
                k.heading('Meet the new product', { align: 'center', size: 34 }),
                k.text(['One sentence on what it is and who it is for.'], { align: 'center' }),
                k.image('The new product'),
              ],
            ],
            { py: 32, name: 'Hero' },
          ),
          k.row(
            [
              [
                k.heading('Faster', { level: 3, align: 'center' }),
                k.text(['What makes it quicker.'], { align: 'center', size: 14 }),
              ],
              [
                k.heading('Simpler', { level: 3, align: 'center' }),
                k.text(['What is easier now.'], { align: 'center', size: 14 }),
              ],
              [
                k.heading('Better value', { level: 3, align: 'center' }),
                k.text(['Why it is worth it.'], { align: 'center', size: 14 }),
              ],
            ],
            { bg: '#ecfeff', py: 20, name: 'Highlights' },
          ),
          k.row(
            [[k.button('See it in action', '#0e7490', '#ffffff', { align: 'center', radius: 6 })]],
            { py: 24, name: 'Call to action' },
          ),
          k.footer('#475569'),
        ],
      };
    },
  },
  {
    key: 'warm-welcome',
    name: 'Welcome email',
    category: 'welcome',
    description: 'Greet new subscribers by name and point them to three first steps.',
    build: () => {
      const k = kit('wl');
      return {
        version: EMAIL_DOCUMENT_VERSION,
        settings: settings({
          preheader: 'Thanks for joining. Here is how to get started.',
          backgroundColor: '#f0fdf4',
          fontFamily: 'verdana',
          fontSize: 15,
          textColor: '#14532d',
          linkColor: '#15803d',
        }),
        rows: [
          k.row([[k.image('Logo', { width: 140, logo: true })]], { py: 16, name: 'Logo' }),
          k.row(
            [
              [
                k.heading('Welcome, {{contact.first_name|friend}}!'),
                k.text([
                  'Thanks for joining {{organisation.name}}. We are glad you are here. Here are three good places to start:',
                ]),
                k.list(
                  [
                    'Set up your account in a couple of minutes',
                    'Explore what other people are doing',
                    'Tell us what you would like to hear about',
                  ],
                  { ordered: true },
                ),
                k.button('Get started', '#15803d', '#ffffff', { radius: 6 }),
                k.text(['If you ever need help, just reply. A real person reads every email.'], {
                  size: 14,
                }),
              ],
            ],
            { py: 24, name: 'Welcome' },
          ),
          k.footer('#166534', '#dcfce7'),
        ],
      };
    },
  },
  {
    key: 'event-invitation',
    name: 'Event invitation',
    category: 'event',
    description: 'Date, time and place up front, with an agenda and an RSVP button.',
    build: () => {
      const k = kit('ev');
      return {
        version: EMAIL_DOCUMENT_VERSION,
        settings: settings({
          preheader: 'You are invited. Save the date.',
          fontFamily: 'helvetica',
          headingFontFamily: 'georgia',
          textColor: '#1c1917',
          linkColor: '#b45309',
        }),
        rows: [
          k.row(
            [
              [
                k.text([[{ text: 'YOU ARE INVITED', bold: true }]], {
                  align: 'center',
                  color: '#fde68a',
                  size: 13,
                }),
                k.heading('An evening with {{organisation.name}}', {
                  align: 'center',
                  color: '#ffffff',
                }),
              ],
            ],
            { bg: '#292524', py: 36, name: 'Invitation' },
          ),
          k.row(
            [
              [
                k.heading('When', { level: 3 }),
                k.text(['Thursday 12 March', '6:30 pm – 9:00 pm'], { size: 15 }),
              ],
              [
                k.heading('Where', { level: 3 }),
                k.text(['The venue name', 'Street address, city'], { size: 15 }),
              ],
            ],
            { bg: '#fffbeb', py: 16, name: 'Details' },
          ),
          k.row(
            [
              [
                k.heading('The plan', { level: 2 }),
                k.list([
                  '6:30 pm: Drinks and introductions',
                  '7:15 pm: Talks',
                  '8:15 pm: Questions and conversation',
                ]),
                k.button('Reserve your place', '#b45309', '#ffffff', { radius: 4 }),
              ],
            ],
            { py: 24, name: 'Agenda' },
          ),
          k.footer('#57534e'),
        ],
      };
    },
  },
  {
    key: 'product-showcase',
    name: 'Product showcase',
    category: 'ecommerce',
    description: 'Three products in a row with prices and buttons, under a short intro.',
    build: () => {
      const k = kit('ec');
      const product = (name: string, price: string) => [
        k.image(name),
        k.heading(name, { level: 3, align: 'center' }),
        k.text([price], { align: 'center', color: '#4b5563', size: 14 }),
        k.button('Buy now', '#111827', '#ffffff', { align: 'center', radius: 4 }),
      ];
      return {
        version: EMAIL_DOCUMENT_VERSION,
        settings: settings({
          preheader: 'New in this week.',
          fontFamily: 'arial',
          textColor: '#111827',
          linkColor: '#111827',
        }),
        rows: [
          k.row(
            [
              [k.image('Logo', { width: 120, logo: true })],
              [k.menu(['New in', 'Best sellers', 'Sale'], '#111827')],
            ],
            { py: 12, name: 'Header' },
          ),
          k.row(
            [
              [
                k.heading('New this week', { align: 'center' }),
                k.text(['Three things we think you will like.'], { align: 'center' }),
              ],
            ],
            { py: 16, name: 'Intro' },
          ),
          k.row(
            [
              product('Product one', '£24.00'),
              product('Product two', '£36.00'),
              product('Product three', '£18.00'),
            ],
            { py: 12, name: 'Products' },
          ),
          k.footer('#6b7280', '#f9fafb'),
        ],
      };
    },
  },
  {
    key: 'cart-reminder',
    name: 'Cart reminder',
    category: 'abandoned_cart',
    description: 'A friendly reminder of what was left behind, with a way back to checkout.',
    build: () => {
      const k = kit('ac');
      return {
        version: EMAIL_DOCUMENT_VERSION,
        settings: settings({
          preheader: 'Your basket is saved and waiting.',
          fontFamily: 'system',
          textColor: '#1f2937',
          linkColor: '#be185d',
        }),
        rows: [
          k.row([[k.image('Logo', { width: 120, logo: true })]], { py: 16, name: 'Logo' }),
          k.row(
            [
              [
                k.heading('Still thinking it over, {{contact.first_name|there}}?'),
                k.text([
                  'You left a few things in your basket. We have saved them for you, so you can pick up where you left off.',
                ]),
              ],
            ],
            { py: 16, name: 'Reminder' },
          ),
          k.row(
            [
              [k.image('Item in the basket', { width: 160 })],
              [
                k.heading('Item name', { level: 3 }),
                k.text(['Size, colour or other details', '£45.00'], { size: 14 }),
              ],
            ],
            { bg: '#fdf2f8', py: 12, widths: [40, 60], name: 'Basket item' },
          ),
          k.row(
            [
              [
                k.button('Return to your basket', '#be185d', '#ffffff', { radius: 6 }),
                k.text(['Free returns within 30 days.'], { size: 13, color: '#6b7280' }),
              ],
            ],
            { py: 20, name: 'Call to action' },
          ),
          k.footer('#6b7280'),
        ],
      };
    },
  },
  {
    key: 'order-confirmation',
    name: 'Order confirmation',
    category: 'transactional',
    description: 'A clear receipt layout: order number, items, total and next steps.',
    build: () => {
      const k = kit('tx');
      const line = (item: string, price: string) =>
        k.row([[k.text([item], { size: 15 })], [k.text([price], { size: 15 })]], {
          py: 0,
          widths: [75, 25],
        });
      return {
        version: EMAIL_DOCUMENT_VERSION,
        settings: settings({
          preheader: 'Thanks for your order. Here is your receipt.',
          fontFamily: 'helvetica',
          textColor: '#1f2933',
          linkColor: '#2563eb',
        }),
        rows: [
          k.row([[k.image('Logo', { width: 120, logo: true })]], { py: 16, name: 'Logo' }),
          k.row(
            [
              [
                k.heading('Thanks for your order'),
                k.text([
                  'Hi {{contact.first_name|there}}, we have received your order and are getting it ready.',
                ]),
                k.text([[{ text: 'Order number: ', bold: true }, { text: '#00000' }]]),
              ],
            ],
            { py: 16, name: 'Confirmation' },
          ),
          k.row([[k.divider('#e5e7eb', 4)]], { py: 0 }),
          line('Item one × 1', '£20.00'),
          line('Item two × 2', '£30.00'),
          line('Delivery', '£4.00'),
          k.row([[k.divider('#e5e7eb', 4)]], { py: 0 }),
          k.row(
            [
              [k.text([[{ text: 'Total', bold: true }]])],
              [k.text([[{ text: '£54.00', bold: true }]])],
            ],
            { py: 4, widths: [75, 25], name: 'Total' },
          ),
          k.row(
            [
              [
                k.text(['We will email you again when your order is on its way.']),
                k.button('View your order', '#2563eb', '#ffffff', { radius: 4 }),
              ],
            ],
            { py: 20, name: 'Next steps' },
          ),
          k.footer('#6b7280', '#f9fafb'),
        ],
      };
    },
  },
  {
    key: 'holiday-greetings',
    name: 'Seasonal greetings',
    category: 'seasonal',
    description: 'A warm seasonal message with a thank-you and a gift offer.',
    build: () => {
      const k = kit('ss');
      return {
        version: EMAIL_DOCUMENT_VERSION,
        settings: settings({
          preheader: 'Warm wishes from all of us.',
          backgroundColor: '#14532d',
          contentBackgroundColor: '#fffdf7',
          fontFamily: 'georgia',
          textColor: '#1c1917',
          linkColor: '#b91c1c',
        }),
        rows: [
          k.row(
            [
              [
                k.spacer(12),
                k.heading('Season’s greetings', { align: 'center', color: '#b91c1c', size: 38 }),
                k.text(['from everyone at {{organisation.name}}'], {
                  align: 'center',
                  color: '#57534e',
                }),
              ],
            ],
            { py: 28, name: 'Greeting' },
          ),
          k.row(
            [
              [
                k.text([
                  'Dear {{contact.first_name|friend}},',
                  'Thank you for being with us this year. As a small thank-you, here is a gift for the season.',
                ]),
              ],
            ],
            { py: 8, name: 'Message' },
          ),
          k.row(
            [
              [
                k.heading('A gift for you', { level: 2, align: 'center', color: '#ffffff' }),
                k.text(['Free delivery on every order until 31 December.'], {
                  align: 'center',
                  color: '#fef2f2',
                }),
                k.button('Choose a gift', '#fffdf7', '#b91c1c', { align: 'center', radius: 24 }),
              ],
            ],
            { bg: '#b91c1c', py: 28, name: 'Offer' },
          ),
          k.footer('#57534e'),
        ],
      };
    },
  },
];

/** Validated once at start-up: a broken built-in template fails fast (and in tests). */
export const LIBRARY: readonly LibraryTemplate[] = DEFINITIONS.map((d) => ({
  key: d.key,
  name: d.name,
  category: d.category,
  description: d.description,
  document: emailDocumentSchema.parse(d.build()) as EmailDocument,
}));
