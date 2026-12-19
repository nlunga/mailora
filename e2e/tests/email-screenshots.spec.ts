import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fillMergeFields, type EmailPreview } from '@mailora/shared';
import { registerViaUi, uniqueEmail } from './helpers';

/**
 * Renders a sample newsletter through the real preview API and captures it
 * as an inbox would show it, at desktop and phone widths.
 * Run with: npm run e2e:screenshots
 */
const OUT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../docs/screenshots/email',
);

const pad = (v: number, h = v) => ({ top: v, right: h, bottom: v, left: h });
const none = pad(0);

const newsletter = {
  version: 1,
  settings: {
    width: 600,
    backgroundColor: '#eef1f5',
    contentBackgroundColor: '#ffffff',
    fontFamily: 'helvetica',
    headingFontFamily: 'georgia',
    fontSize: 16,
    lineHeight: 1.6,
    textColor: '#1f2933',
    linkColor: '#2f4ac0',
    preheader: 'Three new engines, a field guide and 20% off this week',
  },
  rows: [
    {
      id: 'brand',
      backgroundColor: '#1e2a4a',
      padding: pad(18, 0),
      columns: [
        {
          id: 'brand-c',
          padding: none,
          blocks: [
            {
              id: 'logo',
              type: 'heading',
              level: 3,
              text: [{ text: 'Analytical Engines' }],
              color: '#ffffff',
              align: 'center',
              padding: pad(4, 25),
            },
          ],
        },
      ],
    },
    {
      id: 'hero',
      padding: pad(0),
      columns: [
        {
          id: 'hero-c',
          padding: none,
          blocks: [
            {
              id: 'hero-img',
              type: 'image',
              src: 'https://images.mailora.test/hero.svg',
              alt: 'Brass gears of the Difference Engine',
              padding: none,
            },
            {
              id: 'hero-h',
              type: 'heading',
              level: 1,
              text: [{ text: 'Hello {{contact.first_name|there}}, spring is here' }],
              padding: pad(28, 32),
            },
            {
              id: 'hero-t',
              type: 'text',
              padding: pad(0, 32),
              content: [
                {
                  type: 'paragraph',
                  children: [
                    { text: 'This month we are shipping three new engines, publishing a ' },
                    { text: 'field guide to punched cards', href: 'https://example.com/guide' },
                    { text: ', and opening the workshop to visitors.' },
                  ],
                },
                {
                  type: 'list',
                  ordered: false,
                  items: [
                    [
                      { text: 'Faster carriage', bold: true },
                      { text: ' — twice the additions per minute' },
                    ],
                    [{ text: 'Quieter gears', bold: true }, { text: ' — new bronze bushings' }],
                    [
                      { text: 'Printed output', bold: true },
                      { text: ' — results straight to paper' },
                    ],
                  ],
                },
              ],
            },
            {
              id: 'hero-b',
              type: 'button',
              label: 'See what’s new',
              href: 'https://example.com/new',
              backgroundColor: '#2f4ac0',
              textColor: '#ffffff',
              borderRadius: 6,
              padding: pad(24, 32),
            },
          ],
        },
      ],
    },
    {
      id: 'products',
      padding: pad(8, 16),
      columns: ['Difference Engine', 'Analytical Engine'].map((name, i) => ({
        id: `p${i}`,
        padding: pad(8),
        blocks: [
          {
            id: `p${i}-img`,
            type: 'image',
            src: `https://images.mailora.test/product-${i}.svg`,
            alt: name,
            borderRadius: 6,
            padding: pad(8, 8),
          },
          { id: `p${i}-h`, type: 'heading', level: 3, text: [{ text: name }], padding: pad(4, 8) },
          {
            id: `p${i}-t`,
            type: 'text',
            fontSize: 14,
            padding: pad(0, 8),
            content: [
              {
                type: 'paragraph',
                children: [
                  {
                    text:
                      i === 0
                        ? 'Tabulates polynomials to 31 digits.'
                        : 'Programmable with punched cards.',
                  },
                ],
              },
            ],
          },
          {
            id: `p${i}-b`,
            type: 'button',
            label: 'Shop now',
            href: `https://example.com/p/${i}`,
            backgroundColor: '#e8edff',
            textColor: '#1e2a4a',
            fontSize: 14,
            align: 'left',
            paddingY: 8,
            paddingX: 16,
            padding: pad(8, 8),
          },
        ],
      })),
    },
    {
      id: 'offer',
      backgroundColor: '#fff4d6',
      padding: pad(20, 32),
      columns: [
        {
          id: 'offer-c',
          padding: none,
          blocks: [
            {
              id: 'offer-t',
              type: 'text',
              align: 'center',
              fontSize: 18,
              padding: pad(4, 0),
              content: [
                {
                  type: 'paragraph',
                  children: [
                    { text: '20% off', bold: true },
                    { text: ' all engines until Sunday with code ' },
                    { text: 'SPRING', bold: true },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
    {
      id: 'footer',
      padding: pad(24, 0),
      backgroundColor: '#eef1f5',
      columns: [
        {
          id: 'footer-c',
          padding: none,
          blocks: [
            {
              id: 'social',
              type: 'social',
              items: [
                { network: 'facebook', href: 'https://facebook.com/example' },
                { network: 'x', href: 'https://x.com/example' },
                { network: 'linkedin', href: 'https://linkedin.com/company/example' },
              ],
              padding: pad(4, 25),
            },
            {
              id: 'menu',
              type: 'menu',
              items: [
                { label: 'Shop', href: 'https://example.com/shop' },
                { label: 'Blog', href: 'https://example.com/blog' },
                { label: 'Contact', href: 'mailto:hello@example.com' },
              ],
              fontSize: 13,
              padding: pad(8, 25),
            },
            {
              id: 'legal',
              type: 'text',
              align: 'center',
              fontSize: 12,
              color: '#52606d',
              padding: pad(4, 25),
              content: [
                {
                  type: 'paragraph',
                  children: [
                    {
                      text: 'You are receiving this because you subscribed to {{organisation.name}} news. ',
                    },
                    { text: 'Unsubscribe', href: '{{unsubscribe_url}}' },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};

/** Placeholder artwork so the run needs no network (images and social icons). */
function placeholder(label: string, colour: string, width: number, height: number) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="${colour}"/><text x="50%" y="50%" fill="#ffffff" font-family="Georgia" font-size="${Math.round(height / 9)}" text-anchor="middle" dominant-baseline="middle">${label}</text></svg>`;
}
async function serveImages(page: Page) {
  await page.route('https://images.mailora.test/**', (route) => {
    const url = route.request().url();
    const body = url.includes('hero')
      ? placeholder('Spring collection', '#8a6d3b', 1200, 520)
      : placeholder(
          url.includes('-0') ? 'Difference' : 'Analytical',
          url.includes('-0') ? '#3d5a80' : '#6b4f7a',
          560,
          400,
        );
    return route.fulfill({ contentType: 'image/svg+xml', body });
  });
  await page.route('https://www.mailjet.com/**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><circle cx="24" cy="24" r="24" fill="#52606d"/></svg>',
    }),
  );
}

test('capture rendered email screenshots', async ({ page, browser }) => {
  test.setTimeout(90_000);
  await registerViaUi(page, {
    name: 'Ada Lovelace',
    email: uniqueEmail('email-shots'),
    organisationName: 'Analytical Engines',
  });
  await page.getByRole('heading', { name: 'Welcome, Ada' }).waitFor();
  const res = await page.request.post('/api/email/preview', {
    data: { document: newsletter, subject: 'Spring at Analytical Engines' },
    headers: { origin: new URL(page.url()).origin },
  });
  expect(res.status(), await res.text()).toBe(200);
  const preview = (await res.json()) as EmailPreview;
  expect(preview.issues.filter((i) => i.severity === 'error')).toEqual([]);

  for (const [name, viewport] of [
    ['newsletter-desktop', { width: 800, height: 900 }],
    ['newsletter-mobile', { width: 375, height: 800 }],
  ] as const) {
    const context = await browser.newContext({
      viewport,
      deviceScaleFactor: name.endsWith('mobile') ? 2 : 1,
    });
    const inbox = await context.newPage();
    await serveImages(inbox);
    // As a subscriber would receive it: merge tags filled in at send time.
    const html = fillMergeFields(
      preview.html,
      preview.merge,
      {
        'contact.first_name': 'Charles',
        'organisation.name': 'Analytical Engines',
        unsubscribe_url: 'https://example.com/unsubscribe',
      },
      'html',
    );
    await inbox.setContent(html, { waitUntil: 'load' });
    await inbox.screenshot({ path: `${OUT}/${name}.png`, fullPage: true });
    await context.close();
  }
});

const BUILDER_OUT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../docs/screenshots/builder',
);

test('capture email builder screenshots', async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await serveImages(page);
  await registerViaUi(page, {
    name: 'Ada Lovelace',
    email: uniqueEmail('builder-shots'),
    organisationName: 'Analytical Engines',
  });
  await page.getByRole('heading', { name: 'Welcome, Ada' }).waitFor();
  const res = await page.request.post('/api/designs', {
    data: { name: 'Spring newsletter', document: newsletter },
    headers: { origin: new URL(page.url()).origin },
  });
  expect(res.status(), await res.text()).toBe(201);
  const { id } = (await res.json()) as { id: string };

  await page.goto('/app/designs');
  await page.getByRole('link', { name: 'Spring newsletter' }).waitFor();
  await page.screenshot({ path: `${BUILDER_OUT}/designs-list.png` });

  await page.goto(`/app/designs/${id}/edit`);
  const canvas = page.getByRole('main', { name: 'Email canvas' });
  await canvas.getByRole('textbox', { name: 'Heading 1 text' }).click();
  await page.mouse.click(5, 300); // leave the editor; the heading stays selected
  await canvas.getByRole('textbox', { name: 'Heading 1 text' }).waitFor();
  await page.getByRole('textbox', { name: 'Button label' }).first().click();
  await page.getByRole('heading', { name: 'Button', level: 2 }).waitFor();
  await page.keyboard.press('Escape');
  await page.screenshot({ path: `${BUILDER_OUT}/builder-editing.png` });

  await page.getByRole('radio', { name: 'Mobile' }).click();
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  await page
    .frameLocator('iframe[title="Email preview"]')
    .getByText(/spring is here/)
    .waitFor({ timeout: 20_000 });
  await page.screenshot({ path: `${BUILDER_OUT}/builder-preview-mobile.png` });

  await page.getByRole('button', { name: 'Back to editing' }).click();
  await page.getByRole('button', { name: /Issues/ }).click();
  await page.getByRole('heading', { name: 'Design checks' }).waitFor();
  await page.screenshot({ path: `${BUILDER_OUT}/builder-issues.png` });
  await context.close();
});

const TEMPLATES_OUT = path.resolve(BUILDER_OUT, '../templates');

test('capture template, brand kit and history screenshots', async ({ browser }) => {
  test.setTimeout(120_000);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await registerViaUi(page, {
    name: 'Ada Lovelace',
    email: uniqueEmail('template-shots'),
    organisationName: 'Analytical Engines',
  });
  await page.getByRole('heading', { name: 'Welcome, Ada' }).waitFor();
  const origin = new URL(page.url()).origin;
  const kit = await page.request.post('/api/brand-kits', {
    headers: { origin },
    data: {
      name: 'Analytical Engines',
      kit: {
        colours: {
          primary: '#1e3a5f',
          secondary: '#b08d57',
          text: '#1f2933',
          link: '#1e3a5f',
          background: '#f3efe6',
          contentBackground: '#ffffff',
        },
        palette: ['#e9dfc9'],
        fonts: { body: 'helvetica', heading: 'georgia' },
        button: {
          backgroundColor: '#1e3a5f',
          textColor: '#ffffff',
          borderRadius: 2,
          fontWeight: 600,
        },
      },
    },
  });
  expect(kit.status(), await kit.text()).toBe(201);

  await page.goto('/app/templates');
  await page.getByRole('button', { name: 'Preview Monthly newsletter' }).waitFor();
  await page.waitForTimeout(500); // thumbnails
  await page.screenshot({ path: `${TEMPLATES_OUT}/template-library.png` });

  await page.goto('/app/brand');
  await page.getByRole('button', { name: 'Edit Analytical Engines' }).click();
  await page.getByRole('dialog').waitFor();
  await page.screenshot({ path: `${TEMPLATES_OUT}/brand-kit-editor.png` });
  await page.keyboard.press('Escape');

  // An email from a template, with the brand kit applied, a saved section and some history.
  await page.goto('/app/templates');
  await page
    .getByRole('listitem')
    .filter({ hasText: 'Product launch' })
    .getByRole('button', { name: 'Use template' })
    .click();
  await page.getByRole('button', { name: 'Create email' }).click();
  await page.waitForURL(/\/app\/designs\/[0-9a-f-]{36}\/edit$/);
  const canvas = page.getByRole('main', { name: 'Email canvas' });
  // Template rows are named, so the footer's group is labelled "Footer".
  await canvas.getByRole('group', { name: 'Footer', exact: true }).focus();
  await page.getByRole('button', { name: 'Save as reusable section' }).click();
  await page.getByRole('textbox', { name: 'Section name' }).fill('Standard footer');
  await page.getByRole('combobox', { name: 'Category' }).selectOption('footer');
  await page.getByRole('button', { name: 'Save section' }).click();
  await page.getByText('A copy of Standard footer, version 1.').waitFor();
  await page.screenshot({ path: `${TEMPLATES_OUT}/builder-saved-section.png` });

  await page.getByRole('button', { name: 'History' }).click();
  await page.getByRole('textbox', { name: 'Name this version' }).fill('Ready for review');
  await page.getByRole('button', { name: 'Save named version' }).click();
  await page.getByText('Ready for review', { exact: true }).waitFor();
  await page.screenshot({ path: `${TEMPLATES_OUT}/builder-history.png` });
  await context.close();
});

const CAMPAIGNS_OUT = path.resolve(BUILDER_OUT, '../campaigns');

test('capture campaign screenshots', async ({ browser }) => {
  test.setTimeout(120_000);
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  await registerViaUi(page, {
    name: 'Ada Lovelace',
    email: uniqueEmail('campaign-shots'),
    organisationName: 'Analytical Engines',
  });
  await page.getByRole('heading', { name: 'Welcome, Ada' }).waitFor();
  const origin = new URL(page.url()).origin;
  const post = async (url: string, data: unknown) => {
    const res = await page.request.post(url, { data, headers: { origin } });
    expect(res.status(), await res.text()).toBe(201);
    return ((await res.json()) as { id: string }).id;
  };
  const audience = await post('/api/audiences', { name: 'Customers' });
  for (const name of ['grace', 'alan', 'katherine']) {
    await post('/api/contacts', {
      email: uniqueEmail(name),
      firstName: name,
      subscriptions: [{ audienceId: audience, status: 'subscribed' }],
      consentAttested: true,
    });
  }
  const id = await post('/api/campaigns', {
    name: 'Spring launch',
    source: { type: 'library', key: 'product-launch' },
  });
  await page.request.patch(`/api/campaigns/${id}`, {
    headers: { origin },
    data: {
      fromName: 'Analytical Engines',
      fromEmail: 'news@analytical.example',
      subject: 'Meet the Difference Engine, {{contact.first_name|friend}}',
      audienceId: audience,
    },
  });
  await post('/api/campaigns', { name: 'Monthly newsletter' });

  await page.goto('/app/campaigns');
  await page.getByRole('link', { name: 'Spring launch' }).waitFor();
  await page.screenshot({ path: `${CAMPAIGNS_OUT}/campaign-list.png` });

  await page.goto(`/app/campaigns/${id}`);
  await page.getByText(/3\s+recipients/).waitFor();
  await page.waitForTimeout(500); // thumbnail
  await page.screenshot({ path: `${CAMPAIGNS_OUT}/campaign-editor.png`, fullPage: true });
  await context.close();
});
