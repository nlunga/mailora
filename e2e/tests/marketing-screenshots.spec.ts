import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import type { AnalyticsDay, AnalyticsOverview } from '@mailora/shared';
import { signUp } from './helpers';

/**
 * The product pictures on the public home page (features/home): the real app
 * with a sample shop's data, at twice the size for sharp screens. The
 * overview's figures are sample figures; the page says so.
 *   npx playwright test -c e2e/playwright.config.ts --project=screenshots marketing-screenshots
 */
const OUT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../apps/web/src/features/home/images',
);
const ORG = 'Northwind Coffee';

test.use({ viewport: { width: 1360, height: 850 }, deviceScaleFactor: 2 });
test.beforeEach(({ page }) => page.setDefaultTimeout(15_000));

async function save(picture: Buffer, name: string, width: number) {
  mkdirSync(OUT, { recursive: true });
  await sharp(picture)
    .resize({ width, withoutEnlargement: true })
    .webp({ quality: 82 })
    .toFile(`${OUT}/${name}.webp`);
}

function api(page: Page) {
  const headers = () => ({ origin: new URL(page.url()).origin });
  return {
    async post(url: string, data: unknown): Promise<string> {
      const res = await page.request.post(url, { data, headers: headers() });
      expect(res.status(), await res.text()).toBe(201);
      return ((await res.json()) as { id: string }).id;
    },
    /** Shown from an https address, as on a live server; the test server has none. */
    async image(name: string, svg: string): Promise<string> {
      const url = `https://images.northwind.example/${name}.png`;
      const body = await sharp(Buffer.from(svg)).png().toBuffer();
      await page.route(url, (route) => route.fulfill({ contentType: 'image/png', body }));
      return url;
    },
  };
}

// ---- The sample shop's email ------------------------------------------------------

const BAG = (x: number, y: number, s: number, bag: string, label: string) => `
  <g transform="translate(${x} ${y}) scale(${s})">
    <path d="M0 34 14 0h132l14 34v206a12 12 0 0 1-12 12H12a12 12 0 0 1-12-12Z" fill="${bag}"/>
    <path d="M0 34 14 0h132l14 34Z" fill="#000" opacity=".16"/>
    <rect x="30" y="88" width="100" height="104" rx="4" fill="${label}"/>
    <circle cx="80" cy="126" r="20" fill="${bag}"/>
    <path d="M70 140c2-14 18-14 20-28" stroke="${label}" stroke-width="4" fill="none"/>
    <rect x="48" y="162" width="64" height="5" rx="2.5" fill="${bag}"/>
    <rect x="58" y="174" width="44" height="4" rx="2" fill="${bag}" opacity=".6"/>
  </g>`;

const HERO = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="560" viewBox="0 0 1200 560">
  <rect width="1200" height="560" fill="#e7b75f"/>
  <circle cx="930" cy="230" r="190" fill="#f3d08a"/>
  <path d="M0 430h1200v130H0Z" fill="#b9672f"/>
  <path d="M0 430h1200v10H0Z" fill="#8f4a1f"/>
  ${BAG(210, 128, 1.22, '#1f3b33', '#f6efe0')}
  ${BAG(410, 190, 0.98, '#a83f22', '#f6efe0')}
  <ellipse cx="800" cy="444" rx="190" ry="22" fill="#8f4a1f"/>
  <ellipse cx="800" cy="432" rx="176" ry="22" fill="#fbf6ea"/>
  <path d="M690 290h220c0 92-40 138-110 138s-110-46-110-138Z" fill="#fffaf0"/>
  <path d="M906 312c62-10 66 78-18 78" fill="none" stroke="#fffaf0" stroke-width="18"/>
  <ellipse cx="800" cy="290" rx="110" ry="20" fill="#f1e6cf"/>
  <ellipse cx="800" cy="292" rx="96" ry="15" fill="#5a2e17"/>
  <g fill="none" stroke="#fffaf0" stroke-width="9" stroke-linecap="round" opacity=".85">
    <path d="M764 246c-18-26 18-40 0-68"/><path d="M806 238c-20-30 20-46 0-80"/><path d="M846 246c-18-26 18-40 0-68"/>
  </g>
</svg>`;

const PRODUCT = (back: string, bag: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="420" viewBox="0 0 480 420"><rect width="480" height="420" fill="${back}"/><ellipse cx="240" cy="372" rx="130" ry="14" fill="#000" opacity=".14"/>${BAG(138, 52, 1.26, bag, '#f6efe0')}</svg>`;

const pad = (y: number, x: number) => ({ top: y, right: x, bottom: y, left: x });
const DARK = '#1f3b33';

function newsletter(hero: string, products: Array<[string, string, string]>) {
  return {
    version: 1,
    settings: {
      width: 600,
      backgroundColor: '#efeae0',
      contentBackgroundColor: '#fffdf8',
      fontFamily: 'helvetica',
      headingFontFamily: 'georgia',
      fontSize: 16,
      lineHeight: 1.6,
      textColor: '#2b2a26',
      linkColor: '#a83f22',
      preheader: 'Three new roasts, and a tasting on Saturday',
    },
    rows: [
      {
        id: 'brand',
        name: 'Header',
        backgroundColor: DARK,
        padding: pad(14, 0),
        columns: [
          {
            id: 'brand-c',
            padding: pad(0, 0),
            blocks: [
              {
                id: 'logo',
                type: 'heading',
                level: 3,
                text: [{ text: 'Northwind Coffee' }],
                align: 'center',
                color: '#f6efe0',
                padding: pad(4, 24),
              },
            ],
          },
        ],
      },
      {
        id: 'hero',
        name: 'Hero',
        padding: pad(0, 0),
        columns: [
          {
            id: 'hero-c',
            padding: pad(0, 0),
            blocks: [
              {
                id: 'pic',
                type: 'image',
                src: hero,
                alt: 'Two bags of coffee and a full cup',
                padding: pad(0, 0),
              },
              {
                id: 'title',
                type: 'heading',
                level: 1,
                text: [{ text: 'The spring roasts are here, {{contact.first_name|friend}}' }],
                align: 'left',
                padding: { top: 26, right: 32, bottom: 4, left: 32 },
              },
              {
                id: 'intro',
                type: 'text',
                content: [
                  {
                    type: 'paragraph',
                    children: [
                      {
                        text: 'Three new coffees landed this week, and we are pouring all of them at ',
                      },
                      { text: 'Saturday’s tasting', bold: true },
                      { text: '. Come early: the cinnamon buns never last.' },
                    ],
                  },
                ],
                align: 'left',
                padding: pad(8, 32),
              },
              {
                id: 'cta',
                type: 'button',
                label: 'See the new roasts',
                href: 'https://example.com/shop',
                align: 'left',
                backgroundColor: '#a83f22',
                textColor: '#ffffff',
                borderRadius: 6,
                padding: { top: 10, right: 32, bottom: 22, left: 32 },
              },
            ],
          },
        ],
      },
      {
        id: 'products',
        name: 'Product grid',
        padding: { top: 0, right: 16, bottom: 20, left: 16 },
        columns: products.map(([src, name, note], i) => ({
          id: `p${i}`,
          padding: pad(0, 8),
          blocks: [
            {
              id: `p${i}-i`,
              type: 'image',
              src,
              alt: `A bag of ${name}`,
              borderRadius: 6,
              padding: pad(0, 0),
            },
            {
              id: `p${i}-t`,
              type: 'text',
              content: [
                { type: 'paragraph', children: [{ text: name, bold: true }] },
                { type: 'paragraph', children: [{ text: note }] },
              ],
              align: 'left',
              fontSize: 14,
              padding: pad(8, 0),
            },
          ],
        })),
      },
      {
        id: 'foot',
        name: 'Footer',
        padding: pad(12, 0),
        columns: [
          {
            id: 'foot-c',
            padding: pad(0, 0),
            blocks: [
              {
                id: 'unsub',
                type: 'text',
                content: [
                  {
                    type: 'paragraph',
                    children: [
                      { text: 'You signed up at our shop. ' },
                      { text: 'Unsubscribe', href: '{{unsubscribe_url}}' },
                    ],
                  },
                ],
                align: 'center',
                fontSize: 13,
                padding: pad(4, 24),
              },
            ],
          },
        ],
      },
    ],
  };
}

test('home page: email builder', async ({ page }) => {
  await signUp(page, 'home-builder', ORG);
  const { post, image } = api(page);
  const hero = await image('spring', HERO);
  const document = newsletter(hero, [
    [await image('kirinyaga', PRODUCT('#dfe6d8', DARK)), 'Kirinyaga', 'Blackcurrant, bright'],
    [await image('huila', PRODUCT('#f3d9c6', '#a83f22')), 'Huila', 'Caramel, red apple'],
    [await image('night-shift', PRODUCT('#dcdfe8', '#2c3550')), 'Night shift', 'Decaf, dark cocoa'],
  ]);
  const id = await post('/api/designs', { name: 'Spring roasts', document });
  await page.goto(`/app/designs/${id}/edit`);
  const canvas = page.getByRole('main', { name: 'Email canvas' });
  await canvas.getByRole('textbox', { name: 'Heading 1 text' }).click();
  await page.waitForLoadState('networkidle');
  await page.mouse.move(0, 0);
  await page.waitForTimeout(400);
  await save(await page.screenshot(), 'builder', 2400);
});

test('home page: automation', async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 1100 });
  await signUp(page, 'home-automation', ORG);
  await api(page).post('/api/audiences', { name: 'Newsletter' });
  await api(page).post('/api/tags', { name: 'Regular' });
  await page.goto('/app/automations');
  await page.getByRole('button', { name: 'New automation' }).click();
  const dialog = page.getByRole('dialog', { name: 'New automation' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Welcome series');
  await expect(dialog.getByRole('combobox', { name: 'Audience' })).toHaveValue(/.+/);
  await dialog.getByRole('button', { name: 'Create automation' }).click();
  const workflow = page.getByLabel('Workflow', { exact: true });
  const close = page.getByRole('button', { name: 'Close step settings' });

  await page.getByRole('button', { name: 'Add a step at the start' }).click();
  await page.getByRole('menuitem', { name: 'Send email' }).click();
  await page.getByRole('textbox', { name: 'Subject' }).fill('Welcome to the coffee club');
  await page.getByRole('textbox', { name: 'Sender name' }).fill(ORG);
  await page.getByRole('textbox', { name: 'Sender email' }).fill('hello@northwind.example');
  await page.getByRole('button', { name: 'Save email settings' }).click();
  await expect(page.getByRole('button', { name: 'Save email settings' })).toBeDisabled();
  await close.click();
  await page.getByRole('button', { name: /^Add a step after “Welcome/ }).click();
  await page.getByRole('menuitem', { name: 'Wait' }).click();
  await page.getByLabel('Wait for').fill('3');
  await page.getByLabel('Unit').selectOption('days');
  await close.click();
  await page.getByRole('button', { name: /^Add a step after “Wait/ }).click();
  await page.getByRole('menuitem', { name: /If/ }).click();
  await page.getByLabel('Email', { exact: true }).selectOption({ index: 1 });
  await close.click();
  await page
    .getByRole('button', { name: /^Add a step/ })
    .filter({ visible: true })
    .nth(3)
    .click();
  await page.getByRole('menuitem', { name: 'Add tag' }).click();
  await workflow.getByText('Add “Regular”').waitFor();
  await close.click();
  // Only the steps: the "problem" labels of an unfinished email are not the point here.
  await page.addStyleTag({ content: '[data-home-hide]{visibility:hidden}' });
  await workflow
    .getByText(/problem/)
    .evaluateAll((all) =>
      (all as unknown as Array<{ setAttribute(k: string, v: string): void }>).forEach((el) =>
        el.setAttribute('data-home-hide', ''),
      ),
    );
  await page.mouse.move(0, 0);
  await page.waitForTimeout(400);
  const box = (await workflow.boundingBox())!;
  const first = (await workflow
    .getByText('When someone subscribes to the audience')
    .boundingBox())!;
  const last = (await workflow.getByText('End', { exact: true }).last().boundingBox())!;
  const top = Math.max(box.y + 2, first.y - 60);
  const ends = await workflow.getByText('End', { exact: true }).all();
  let bottom = last.y;
  for (const end of ends) bottom = Math.max(bottom, (await end.boundingBox())!.y);
  await save(
    await page.screenshot({
      clip: { x: box.x + 2, y: top, width: box.width - 4, height: bottom + 44 - top },
    }),
    'automation',
    1300,
  );
});

test('home page: sign-up form', async ({ page, browser }) => {
  await signUp(page, 'home-form', ORG);
  await api(page).post('/api/audiences', { name: 'Newsletter', doubleOptIn: true });
  await page.goto('/app/forms');
  await page.getByRole('button', { name: 'New form' }).click();
  const dialog = page.getByRole('dialog', { name: 'New form' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Coffee club');
  await expect(dialog.getByRole('combobox', { name: 'Audience people subscribe to' })).toHaveValue(
    /.+/,
  );
  await dialog.getByRole('button', { name: 'Create form' }).click();
  await page.getByRole('textbox', { name: 'Heading' }).fill('Join the coffee club');
  const add = async (type: string, question: string, choices: string) => {
    await page.getByRole('button', { name: type, exact: true }).click();
    await page.getByRole('textbox', { name: 'Question' }).fill(question);
    await page.getByRole('textbox', { name: 'Choices' }).last().fill(choices);
    await page.getByRole('button', { name: 'Add question' }).click();
    await expect(page.getByLabel('Form preview')).toContainText(question);
  };
  await add('Drop-down list', 'How do you brew?', 'Espresso\nFilter\nFrench press');
  await add('Multiple choice', 'What would you like to hear about?', 'New roasts\nOffers\nEvents');
  await page.getByRole('textbox', { name: 'Button colour', exact: true }).fill('#a83f22');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByRole('button', { name: 'Saved' }).waitFor();
  await page.getByRole('button', { name: 'Publish' }).click();
  await page.getByText('Published', { exact: true }).waitFor();
  const hosted = (await page
    .getByRole('link', { name: /\/f\/[A-Za-z0-9]{16}$/ })
    .textContent())!.trim();
  const context = await browser.newContext({
    viewport: { width: 560, height: 900 },
    deviceScaleFactor: 2,
  });
  const visitor = await context.newPage();
  await visitor.goto(hosted);
  await visitor.getByRole('textbox', { name: 'Email address' }).fill('noor@example.com');
  await visitor.getByRole('textbox', { name: /First name/ }).fill('Noor');
  await visitor.getByRole('combobox', { name: /How do you brew/ }).selectOption('Filter');
  await visitor.getByRole('checkbox', { name: 'New roasts' }).check();
  await visitor.getByRole('checkbox', { name: 'Events' }).check();
  await visitor.evaluate('document.activeElement.blur()');
  const card = visitor.locator('form').locator('xpath=ancestor-or-self::*[h1 or h2][1]');
  await save(await card.screenshot(), 'form', 1000);
  await context.close();
});

/** A believable month for a shop with a few thousand subscribers. */
function sampleFigures(real: AnalyticsOverview): AnalyticsOverview {
  const sends = new Map([
    [3, 2380],
    [10, 2415],
    [17, 1160],
    [24, 2490],
  ]);
  const days: AnalyticsDay[] = real.days.map((d, i) => {
    const since = (n: number) => sends.get(i - n) ?? 0;
    const wave = (rate: number) =>
      Math.round(
        rate * (since(0) + since(1) * 0.42 + since(2) * 0.16 + since(3) * 0.07) + (i % 4) * 3,
      );
    return {
      ...d,
      sent: since(0) + 18 + ((i * 7) % 11),
      humanOpens: wave(0.24),
      humanClicks: wave(0.038),
      newSubscriptions: 4 + ((i * 5) % 9),
    };
  });
  const sent = days.reduce((n, d) => n + d.sent, 0);
  const rates = (open: number, click: number) => ({
    ...real.current.rates,
    openRate: open,
    clickRate: click,
    clickToOpenRate: click / open,
    bounceRate: 0.006,
    complaintRate: 0.0002,
    unsubscribeRate: 0.0021,
  });
  const campaign = (name: string, ago: number, total: number, open: number, click: number) => ({
    id: `sample-${ago}`,
    name,
    status: 'completed' as const,
    startedAt: new Date(Date.now() - ago * 86_400_000).toISOString(),
    audienceName: 'Newsletter',
    totals: {
      sent: total,
      delivered: total,
      hardBounces: 4,
      softBounces: 9,
      complaints: 0,
      unsubscribes: 5,
      opensUnique: Math.round(total * open * 1.3),
      opensHumanUnique: Math.round(total * open),
      clicksUnique: Math.round(total * click * 1.1),
      clicksHumanUnique: Math.round(total * click),
    },
    rates: rates(open, click),
  });
  return {
    ...real,
    current: {
      ...real.current,
      sent,
      campaignsSent: 4,
      newContacts: 236,
      newSubscriptions: 229,
      unsubscribedContacts: 19,
      rates: rates(0.412, 0.061),
    },
    previous: {
      ...real.previous,
      sent: Math.round(sent * 0.91),
      campaignsSent: 4,
      newContacts: 188,
      newSubscriptions: 181,
      unsubscribedContacts: 23,
      rates: { ...rates(0.387, 0.054), bounceRate: 0.009, unsubscribeRate: 0.0026 },
    },
    contacts: { total: 2694, activeSubscribers: 2508 },
    days,
    campaigns: [
      campaign('Spring roasts', 5, 2490, 0.431, 0.072),
      campaign('Saturday tasting', 12, 1160, 0.468, 0.081),
      campaign('A guide to pour-over', 19, 2415, 0.402, 0.049),
      campaign('What we are brewing', 26, 2380, 0.377, 0.052),
    ],
    refreshedAt: new Date().toISOString(),
  };
}

test('home page: overview', async ({ page }) => {
  await signUp(page, 'home-overview', ORG);
  await page.route(/\/api\/analytics\/overview/, async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: sampleFigures((await response.json()) as AnalyticsOverview),
    });
  });
  await page.goto('/app');
  await page.getByRole('region', { name: 'Key figures' }).waitFor();
  await page.waitForTimeout(1000); // charts
  await page.mouse.move(0, 0);
  await save(await page.screenshot(), 'overview', 2200);
});
