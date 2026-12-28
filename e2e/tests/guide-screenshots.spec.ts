import { expect, test, type Locator, type Page } from '@playwright/test';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { createDatabase } from '../../apps/api/src/db/client';
import { handleAnalyticsRollup } from '../../apps/api/src/jobs/analytics';
import { base32Decode, hotp, totpStep } from '../../apps/api/src/lib/totp';
import { PASSWORD, capturePage, signUp, uniqueEmail, waitForEmail } from './helpers';

/**
 * Step-by-step screenshots for the tutorials (docs/tutorials) and for screens
 * the other screenshot runs do not cover. Each test does what its tutorial
 * says, in the real app; the control a step uses is outlined.
 * Run with: npm run e2e:screenshots
 */
const OUT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../docs/screenshots/guides',
);
const ORG = 'Northwind Coffee';
const BROWSER =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

test.use({ viewport: { width: 1280, height: 800 } });
test.beforeEach(({ page }) => page.setDefaultTimeout(15_000));

type Outlined = { style: { outline: string; outlineOffset: string } };

/** The screen with the controls a step uses outlined; `full` for the whole page. */
async function step(page: Page, name: string, marks: Locator[] = [], full = false) {
  for (const m of marks) {
    await m.first().scrollIntoViewIfNeeded();
    await m.first().evaluate((el) => {
      const s = (el as unknown as Outlined).style;
      s.outline = '3px solid #c93f0c';
      s.outlineOffset = '3px';
    });
  }
  await page.mouse.move(0, 0);
  await page.waitForTimeout(350); // transitions
  const file = `${OUT}/${name}.png`;
  await (full ? capturePage(page, file) : page.screenshot({ path: file }));
  for (const m of marks) {
    await m
      .first()
      .evaluate((el) => {
        const s = (el as unknown as Outlined).style;
        s.outline = '';
        s.outlineOffset = '';
      })
      .catch(() => undefined);
  }
}

/** One part of the page, with room around it. */
async function closeUp(page: Page, name: string, part: Locator) {
  await part.scrollIntoViewIfNeeded();
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.width, height: 2200 });
  await page.waitForTimeout(350);
  const box = (await part.boundingBox())!;
  await page.screenshot({
    path: `${OUT}/${name}.png`,
    clip: { x: box.x - 16, y: box.y - 16, width: box.width + 32, height: box.height + 32 },
  });
  await page.setViewportSize(size);
}

function api(page: Page) {
  const headers = () => ({ origin: new URL(page.url()).origin });
  return {
    async post(url: string, data: unknown): Promise<string> {
      const res = await page.request.post(url, { data, headers: headers() });
      expect(res.status(), await res.text()).toBe(201);
      return ((await res.json()) as { id: string }).id;
    },
    async patch(url: string, data: unknown): Promise<void> {
      const res = await page.request.patch(url, { data, headers: headers() });
      expect(res.status(), await res.text()).toBeLessThan(300);
    },
    /** Give buttons a link and empty image blocks a picture, as a designer would. */
    async finishDesign(designId: string): Promise<void> {
      const uploaded = await page.request.post('/api/images?name=spring-roast.png', {
        data: await photo(page, 'Spring roast', '#7c4a2d', '#e8c39e'),
        headers: { ...headers(), 'content-type': 'image/png' },
      });
      expect(uploaded.status(), await uploaded.text()).toBeLessThan(300);
      const image = (await uploaded.json()) as { url?: string; image?: { url: string } };
      const src = image.url ?? image.image!.url;
      const detail = (await (await page.request.get(`/api/designs/${designId}`)).json()) as {
        revision: number;
        document: {
          rows: Array<{
            columns: Array<{
              blocks: Array<{ type: string; href?: string; src?: string; alt?: string }>;
            }>;
          }>;
        };
      };
      for (const row of detail.document.rows)
        for (const col of row.columns)
          for (const block of col.blocks) {
            if (block.type === 'button') block.href = 'https://example.com/shop';
            if (block.type === 'image' && !block.src) {
              block.src = src;
              block.alt = 'A bag of spring roast coffee';
            }
          }
      const saved = await page.request.put(`/api/designs/${designId}`, {
        data: { revision: detail.revision, document: detail.document },
        headers: headers(),
      });
      expect(saved.status(), await saved.text()).toBe(200);
    },
  };
}

/** E2E has no real DNS: records the domain as verified once its first check has run. */
async function verifiedDomain(page: Page, domain: string): Promise<string> {
  const id = await api(page).post('/api/sending-domains', { domain });
  await expect
    .poll(
      async () =>
        (
          (await (await page.request.get(`/api/sending-domains/${id}`)).json()) as {
            lastCheckedAt: string | null;
          }
        ).lastCheckedAt,
      { timeout: 30_000 },
    )
    .not.toBeNull();
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_MIGRATION_URL });
  await db.connect();
  try {
    await db.query(
      `update sending_domains set dkim_status = 'verified', verified_at = now(),
              last_checked_at = now(), updated_at = now(),
              provider_status = case when provider_status = 'pending' then 'not_applicable'
                                     else provider_status end
        where id = $1`,
      [id],
    );
  } finally {
    await db.end();
  }
  return id;
}

const PEOPLE = [
  ['Amara', 'Okafor'],
  ['Liam', 'Chen'],
  ['Sofia', 'Rossi'],
  ['Zanele', 'Dlamini'],
  ['Mateo', 'García'],
  ['Yuki', 'Tanaka'],
] as const;

async function subscribers(page: Page, audienceId: string): Promise<string[]> {
  const out: string[] = [];
  for (const [firstName, lastName] of PEOPLE) {
    const email = uniqueEmail(firstName.toLowerCase());
    out.push(email);
    await api(page).post('/api/contacts', {
      email,
      firstName,
      lastName,
      subscriptions: [{ audienceId, status: 'subscribed' }],
      consentAttested: true,
    });
  }
  return out;
}

/** A dummy photo drawn in the browser. */
async function photo(page: Page, label: string, from: string, to: string): Promise<Buffer> {
  const base64 = await page.evaluate<string>(`(() => {
    const c = document.createElement('canvas'); c.width = 1200; c.height = 640;
    const g = c.getContext('2d'); const f = g.createLinearGradient(0, 0, 1200, 640);
    f.addColorStop(0, ${JSON.stringify(from)}); f.addColorStop(1, ${JSON.stringify(to)});
    g.fillStyle = f; g.fillRect(0, 0, 1200, 640);
    g.fillStyle = 'rgba(255,255,255,.92)'; g.font = '600 84px Georgia'; g.textAlign = 'center';
    g.fillText(${JSON.stringify(label)}, 600, 345);
    return c.toDataURL('image/png').split(',')[1];
  })()`);
  return Buffer.from(base64, 'base64');
}

test('tutorial: first campaign', async ({ page }) => {
  test.setTimeout(240_000);
  await signUp(page, 'guide-campaign', ORG);
  const { finishDesign } = api(page);
  await verifiedDomain(page, 'northwind.example');

  await page.goto('/app/audiences');
  await page.getByLabel('Name').fill('Newsletter');
  await page.getByLabel(/^Description/).fill('Monthly coffee news and offers');
  await step(page, 'campaign-1-audience', [page.getByRole('button', { name: 'Create audience' })]);
  await page.getByRole('button', { name: 'Create audience' }).click();
  await page.getByRole('link', { name: 'Newsletter' }).waitFor();
  const audiences = (await (await page.request.get('/api/audiences')).json()) as {
    audiences?: Array<{ id: string }>;
  };
  const list = Array.isArray(audiences) ? audiences : audiences.audiences!;
  const people = await subscribers(page, (list as Array<{ id: string }>)[0]!.id);

  await page.goto('/app/campaigns');
  await page.getByRole('button', { name: 'New campaign' }).click();
  const dialog = page.getByRole('dialog', { name: 'New campaign' });
  await dialog.getByRole('textbox', { name: 'Campaign name' }).fill('Spring roast launch');
  await dialog
    .getByRole('combobox', { name: 'Start from' })
    .selectOption({ label: 'Mailora template: Product launch' });
  await step(page, 'campaign-2-new', [dialog.getByRole('button', { name: 'Create campaign' })]);
  await dialog.getByRole('button', { name: 'Create campaign' }).click();
  await page.getByRole('heading', { name: 'Spring roast launch' }).waitFor();
  await page.getByText('Must fix').first().waitFor();
  await page.waitForTimeout(800); // thumbnail
  await step(
    page,
    'campaign-3-checks',
    [page.getByRole('list', { name: 'Campaign checks' })],
    true,
  );

  await page.getByRole('textbox', { name: 'Sender name' }).fill('Northwind Coffee');
  await page.getByRole('textbox', { name: 'Sender email' }).fill('hello@northwind.example');
  await page
    .getByRole('textbox', { name: 'Subject' })
    .fill('Our spring roast is here, {{contact.first_name|friend}}');
  await page.getByRole('textbox', { name: 'Preview text' }).fill('Bright, floral and 15% off');
  await page.getByRole('combobox', { name: 'Audience' }).selectOption({ label: 'Newsletter' });
  await page.evaluate('window.scrollTo(0, 0)');
  await step(
    page,
    'campaign-4-details',
    [page.getByRole('button', { name: 'Save changes' })],
    true,
  );
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByText('All changes saved').waitFor();

  const id = page.url().split('/').pop()!;
  const campaign = (await (await page.request.get(`/api/campaigns/${id}`)).json()) as {
    designId: string;
  };
  await finishDesign(campaign.designId);
  await page.getByRole('link', { name: 'Edit email' }).click();
  const canvas = page.getByRole('main', { name: 'Email canvas' });
  await canvas.getByRole('textbox', { name: 'Heading 1 text' }).click();
  await page.waitForTimeout(500);
  await step(page, 'campaign-5-builder');
  await page.goto(`/app/campaigns/${id}`);
  await page.getByText(/6\s+recipients/).waitFor();

  await step(page, 'campaign-6-test', [page.getByRole('button', { name: 'Send test' })]);
  await page.getByRole('button', { name: 'Send test' }).click();
  await page.getByText(/Test on its way to 1 person/).waitFor();
  await page.getByRole('radio', { name: 'Send now' }).check();
  await step(page, 'campaign-7-send', [page.getByRole('button', { name: 'Send campaign…' })]);
  await page.getByRole('button', { name: 'Send campaign…' }).click();
  const confirm = page.getByRole('dialog', { name: 'Send this campaign?' });
  await confirm.getByRole('checkbox', { name: 'Yes, send to 6 people' }).check();
  await step(page, 'campaign-8-confirm', [confirm.getByRole('button', { name: 'Send now' })]);
  await confirm.getByRole('button', { name: 'Send now' }).click();
  await page.getByText(/Sent to 6 of 6 recipients/).waitFor({ timeout: 60_000 });

  const received = [];
  for (const address of people) received.push(await waitForEmail(address, /spring roast/));
  await page.waitForTimeout(11_000); // past the link-scanner window
  for (const [i, email] of received.entries()) {
    const pixel = email.html.match(/<img src="(https?:\/\/[^"]+\/api\/t\/o\/[\w-]+\.gif)"/)?.[1];
    const link = email.html.match(/href="(https?:\/\/[^"]+\/api\/t\/c\/[\w-]+\/\d+)"/)?.[1];
    const headers = { 'user-agent': BROWSER };
    if (i < 5) await page.request.get(pixel!, { headers });
    if (i < 3) await page.request.get(link!, { headers, maxRedirects: 0 });
  }
  const report = page.getByRole('region', { name: 'Report' });
  await expect(async () => {
    await page.reload();
    await expect(report.getByText('5 people', { exact: true })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 60_000, intervals: [3_000] });
  await page.waitForTimeout(600); // charts
  await closeUp(page, 'campaign-9-report', report);

  // The overview's daily figures: run the five-minute update now.
  const { db, close } = createDatabase({
    connectionString:
      process.env.E2E_DATABASE_URL ??
      'postgres://mailora_app:mailora_app@localhost:5432/mailora_e2e',
    max: 1,
    statementTimeoutMs: 30_000,
  });
  await handleAnalyticsRollup(db).finally(close);
  await page.goto('/app');
  await page.getByRole('region', { name: 'Key figures' }).waitFor();
  await page.waitForTimeout(800); // charts
  await step(page, 'overview-active', [], true);

  // What a reader sees after choosing Unsubscribe in the email.
  const unsubscribe = received[5]!.text.match(/https?:\/\/[^\s/]+(\/unsubscribe\/[^\s>)]+)/)?.[1];
  await page.goto(unsubscribe!);
  await page.getByRole('button', { name: 'Unsubscribe' }).waitFor();
  await page.screenshot({ path: `${OUT}/unsubscribe-page.png` });
});

test('tutorial: import, segment and export', async ({ page }) => {
  test.setTimeout(120_000);
  await signUp(page, 'guide-import', ORG);
  const { post } = api(page);
  await post('/api/audiences', { name: 'Newsletter' });

  await page.goto('/app/contacts/settings');
  await page.getByLabel('Field name').fill('City');
  await step(page, 'import-1-field', [page.getByRole('button', { name: 'Add field' })]);
  await page.getByRole('button', { name: 'Add field' }).click();
  await page.getByText('{{contact.city}}').waitFor();
  await post('/api/custom-fields', { label: 'Orders', key: 'orders', type: 'number' });
  await post('/api/tags', { name: 'Shop customer' });

  await page.goto('/app/contacts/imports');
  await page.getByRole('heading', { name: 'Import contacts' }).waitFor();
  await step(page, 'import-2-upload');
  const rows = [
    ['amara', 'Amara', 'Okafor', 'Lagos', '12'],
    ['liam', 'Liam', 'Chen', 'London', '3'],
    ['sofia', 'Sofia', 'Rossi', 'Milan', '7'],
    ['zanele', 'Zanele', 'Dlamini', 'Durban', '15'],
    ['mateo', 'Mateo', 'García', 'Madrid', '1'],
    ['yuki', 'Yuki', 'Tanaka', 'Osaka', 'ten'],
  ].map(([m, ...rest]) => [`${m}@shop.example`, ...rest].join(','));
  await page.locator('input[type=file]').setInputFiles({
    name: 'shop-customers.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      ['Email,First name,Last name,City,Orders', ...rows, 'not-an-address,Broken,Row,,'].join('\n'),
    ),
  });
  await page.getByRole('heading', { name: 'Match columns' }).first().waitFor();
  await page.getByLabel('Add to audience').selectOption({ label: 'Newsletter' });
  await page.getByLabel('Status for people new to this audience').selectOption('subscribed');
  const consent = page.getByLabel(/everyone in this file agreed/);
  await consent.check();
  await page.evaluate('window.scrollTo(0, 0)');
  const go = page.getByRole('button', { name: /^Import \d+ rows$/ });
  await step(page, 'import-3-match', [go], true);
  await go.click();
  await page.getByRole('heading', { name: 'Import finished' }).waitFor({ timeout: 30_000 });
  await step(page, 'import-4-result', [page.getByRole('link', { name: /problem row/ })], true);

  await page.goto('/app/segments/new');
  await page.getByLabel('Name').fill('Loyal customers');
  await page.getByLabel('Group 1, condition 1: what to check').selectOption({ label: 'Orders' });
  await page.getByLabel('Group 1, condition 1: comparison').selectOption({ label: 'is at least' });
  await page.getByLabel('Group 1, condition 1: value').fill('5');
  await page.getByText('contacts match').waitFor();
  await page.waitForTimeout(800);
  await step(page, 'import-5-segment', [page.getByRole('button', { name: 'Save segment' })], true);
  await page.getByRole('button', { name: 'Save segment' }).click();
  await page.getByText('Segment saved.').waitFor();
  await page.getByRole('link', { name: 'View contacts' }).click();
  await page.getByRole('link', { name: 'Zanele Dlamini' }).waitFor();
  const exportButton = page.getByRole('button', { name: 'Export', exact: true });
  await step(page, 'import-6-export', [exportButton]);
  await exportButton.click();
  await page.getByText(/Your export is being built/).waitFor();
  await page.goto('/app/exports');
  await page
    .getByRole('list', { name: 'Your exports' })
    .getByText('Ready')
    .waitFor({ timeout: 20_000 });
  await step(page, 'exports');
});

test('tutorial: sign-up form', async ({ page, browser }) => {
  test.setTimeout(150_000);
  await signUp(page, 'guide-form', ORG);
  await api(page).post('/api/audiences', { name: 'Newsletter', doubleOptIn: true });

  await page.goto('/app/forms');
  await page.getByRole('button', { name: 'New form' }).click();
  const dialog = page.getByRole('dialog', { name: 'New form' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Website sign-up');
  await expect(dialog.getByRole('combobox', { name: 'Audience people subscribe to' })).toHaveValue(
    /.+/,
  );
  await step(page, 'form-1-new', [dialog.getByRole('button', { name: 'Create form' })]);
  await dialog.getByRole('button', { name: 'Create form' }).click();
  await page.getByRole('textbox', { name: 'Heading' }).fill('Join the coffee club');

  await page.getByRole('button', { name: 'Drop-down list' }).click();
  await page.getByRole('textbox', { name: 'Question' }).fill('How do you brew?');
  await page.getByRole('textbox', { name: 'Choices' }).fill('Espresso\nFilter\nFrench press');
  await page.setViewportSize({ width: 1280, height: 1000 });
  await step(page, 'form-2-question', [
    page.getByRole('group', { name: 'Question types' }),
    page.getByRole('button', { name: 'Add question' }),
  ]);
  const add = async (type: string, question: string, choices?: string) => {
    await page.getByRole('button', { name: type, exact: true }).click();
    await page.getByRole('textbox', { name: 'Question' }).fill(question);
    if (choices) await page.getByRole('textbox', { name: 'Choices' }).last().fill(choices);
    await page.getByRole('button', { name: 'Add question' }).click();
    await expect(page.getByLabel('Form preview')).toContainText(question);
  };
  await page.getByRole('button', { name: 'Add question' }).click();
  await add('Multiple choice', 'What would you like to hear about?', 'New roasts\nOffers\nEvents');
  await add('Rating (1 to 5)', 'How much do you love coffee?');
  await add('Must agree', 'I am 16 or older');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate('window.scrollTo(0, 0)');
  await closeUp(
    page,
    'form-3-field',
    page.getByRole('listitem').filter({ has: page.getByLabel('Show How do you brew? as') }),
  );
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByRole('button', { name: 'Saved' }).waitFor();
  await step(page, 'form-4-publish', [page.getByRole('button', { name: 'Publish' })]);
  await page.getByRole('button', { name: 'Publish' }).click();
  await page.getByText('Published', { exact: true }).waitFor();
  const share = page.getByRole('heading', { name: 'Share and embed' }).locator('xpath=..');
  await closeUp(page, 'form-5-share', share);
  const hosted = (await page
    .getByRole('link', { name: /\/f\/[A-Za-z0-9]{16}$/ })
    .textContent())!.trim();

  // A visitor: the hosted page, filled in and sent, then the emailed link.
  const visitor = await (
    await browser.newContext({ viewport: { width: 900, height: 1000 } })
  ).newPage();
  const address = uniqueEmail('noor');
  await visitor.goto(hosted);
  await visitor.waitForTimeout(2_200); // the bot check
  await visitor.getByRole('textbox', { name: 'Email address' }).fill(address);
  await visitor.getByRole('textbox', { name: /First name/ }).fill('Noor');
  await visitor.getByRole('combobox', { name: /How do you brew/ }).selectOption('Filter');
  await visitor.getByRole('checkbox', { name: 'New roasts' }).check();
  await visitor.getByRole('checkbox', { name: 'Events' }).check();
  await visitor.getByRole('radio', { name: '5' }).check();
  await visitor.getByRole('checkbox', { name: 'I am 16 or older' }).check();
  await visitor.screenshot({ path: `${OUT}/form-6-hosted.png`, fullPage: true });
  await visitor.getByRole('button', { name: 'Subscribe' }).click();
  await visitor.getByRole('status').waitFor();
  await visitor.setViewportSize({ width: 900, height: 420 });
  await visitor.screenshot({ path: `${OUT}/form-7-thanks.png` });
  const mail = await waitForEmail(address, /Confirm your subscription/);
  await visitor
    .goto(mail.text.match(/https?:\/\/[^\s/]+(\/f\/confirm\/[A-Za-z0-9_%-]+)/)![1]!, {
      referer: hosted,
    })
    .catch(async () => {
      await visitor.goto(
        new URL(hosted).origin + mail.text.match(/(\/f\/confirm\/[A-Za-z0-9_%-]+)/)![1]!,
      );
    });
  await visitor.getByRole('button', { name: 'Confirm subscription' }).waitFor();
  await visitor.screenshot({ path: `${OUT}/form-8-confirm.png` });
  await visitor.getByRole('button', { name: 'Confirm subscription' }).click();
  await visitor.getByRole('heading', { name: 'Subscription confirmed' }).waitFor();

  // The same form embedded in a website.
  const publicId = hosted.split('/').pop()!;
  const origin = new URL(hosted).origin;
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html lang="en"><head><title>Northwind</title><style>
body{margin:0;font:17px/1.6 Georgia,serif;color:#2b211b;background:#f7f1e8}
header{background:#3b2a20;color:#fff;padding:18px 48px;font-size:22px}
main{display:grid;grid-template-columns:1fr 440px;gap:48px;padding:48px;max-width:1100px;margin:auto}
h1{font-size:40px;line-height:1.15;margin:0 0 12px}</style></head><body>
<header>Northwind Coffee</header><main><div><h1>Small-batch coffee, roasted on Tuesdays</h1>
<p>Fresh beans from growers we know by name, sent the day after roasting. Join the club for new
roasts, tasting events and members’ offers.</p></div>
<div data-mailora-form="${publicId}"></div></main>
<script src="${origin}/api/f/embed.js" async></script></body></html>`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await visitor.setViewportSize({ width: 1200, height: 860 });
    await visitor.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    await visitor.getByRole('heading', { name: 'Join the coffee club' }).waitFor();
    await visitor.screenshot({ path: `${OUT}/form-9-embedded.png` });
  } finally {
    server.close();
  }

  await page.goto('/app/contacts');
  await page.getByRole('link', { name: /Noor/ }).click();
  await page.getByRole('heading', { name: 'Noor' }).waitFor();
  await page.waitForTimeout(500);
  await step(page, 'form-10-contact', [], true);
});

test('tutorial: welcome automation', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUp(page, 'guide-automation', ORG);
  const { post, finishDesign } = api(page);
  await verifiedDomain(page, 'northwind-roasters.example');
  await post('/api/audiences', { name: 'Newsletter' });
  await post('/api/tags', { name: 'Engaged' });

  await page.goto('/app/automations');
  await page.getByRole('button', { name: 'New automation' }).click();
  const dialog = page.getByRole('dialog', { name: 'New automation' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Welcome series');
  await expect(dialog.getByRole('combobox', { name: 'Audience' })).toHaveValue(/.+/);
  await step(page, 'automation-1-new', [dialog.getByRole('button', { name: 'Create automation' })]);
  await dialog.getByRole('button', { name: 'Create automation' }).click();
  const workflow = page.getByLabel('Workflow', { exact: true });
  await workflow.getByText('When someone subscribes to the audience').click();
  await page.getByLabel('Starts when a contact').waitFor();
  await step(page, 'automation-2-trigger', [page.getByLabel('Starts when a contact')]);
  const close = page.getByRole('button', { name: 'Close step settings' });
  if (await close.isVisible()) await close.click();

  await page.getByRole('button', { name: 'Add a step at the start' }).click();
  await step(page, 'automation-3-add-step', [page.getByRole('menuitem', { name: 'Send email' })]);
  await page.getByRole('menuitem', { name: 'Send email' }).click();
  await page
    .getByRole('textbox', { name: 'Subject' })
    .fill('Welcome, {{contact.first_name|there}}');
  await page.getByRole('textbox', { name: 'Sender name' }).fill('Northwind Coffee');
  await page
    .getByRole('textbox', { name: 'Sender email' })
    .fill('hello@northwind-roasters.example');
  await step(page, 'automation-4-email', [
    page.getByRole('button', { name: 'Save email settings' }),
  ]);
  await page.getByRole('button', { name: 'Save email settings' }).click();
  await expect(page.getByRole('button', { name: 'Save email settings' })).toBeDisabled();
  await close.click();

  await page.getByRole('button', { name: /^Add a step after “Welcome/ }).click();
  await page.getByRole('menuitem', { name: 'Wait' }).click();
  await page.getByLabel('Wait for').fill('3');
  await page.getByLabel('Unit').selectOption('days');
  await step(page, 'automation-5-wait', [page.getByLabel('Wait for'), page.getByLabel('Unit')]);
  await close.click();
  await page.getByRole('button', { name: /^Add a step after “Wait/ }).click();
  await page.getByRole('menuitem', { name: /If/ }).click();
  await page.getByLabel('Check', { exact: true }).waitFor();
  await page.getByLabel('Email', { exact: true }).selectOption({ index: 1 });
  await step(page, 'automation-6-condition', [
    page.getByLabel('Check', { exact: true }),
    page.getByLabel('Email', { exact: true }),
  ]);
  await close.click();
  await page
    .getByRole('button', { name: /^Add a step/ })
    .filter({ visible: true })
    .nth(3)
    .click();
  await page.getByRole('menuitem', { name: 'Add tag' }).click();
  await workflow.getByText('Add “Engaged”').waitFor();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await close.click();
  const id = page.url().split('/').pop()!;
  const automation = (await (await page.request.get(`/api/automations/${id}`)).json()) as {
    emails: Array<{ designId: string }>;
  };
  await finishDesign(automation.emails[0]!.designId);
  await page.reload();
  await page.getByText(/^Ready to publish/).waitFor();
  await step(page, 'automation-7-publish', [page.getByRole('button', { name: 'Publish' })], true);
  await page.getByRole('button', { name: 'Publish' }).click();
  await page.getByText('Active', { exact: true }).waitFor();
});

test('tutorial: email builder', async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUp(page, 'guide-builder', ORG);
  const { post } = api(page);
  await post('/api/custom-fields', { label: 'Plan', key: 'plan', type: 'text' });

  // The image library, which the email then uses.
  await page.goto('/app/images');
  await page.getByText('No images yet').waitFor();
  await page.locator('input[type=file]').setInputFiles([
    {
      name: 'spring-roast.png',
      mimeType: 'image/png',
      buffer: await photo(page, 'Spring roast', '#7c4a2d', '#e8c39e'),
    },
    {
      name: 'cold-brew.png',
      mimeType: 'image/png',
      buffer: await photo(page, 'Cold brew', '#1f3b73', '#8ec5fc'),
    },
    {
      name: 'latte-art.png',
      mimeType: 'image/png',
      buffer: await photo(page, 'Latte art', '#5a3a22', '#d9a066'),
    },
    {
      name: 'tasting-day.png',
      mimeType: 'image/png',
      buffer: await photo(page, 'Tasting day', '#2f6f4e', '#c8e6a0'),
    },
  ]);
  await page
    .getByRole('button', { name: /^Open / })
    .nth(3)
    .waitFor({ timeout: 60_000 });
  await page.waitForTimeout(800);
  await step(page, 'images-library', [page.getByRole('button', { name: 'Upload images' })]);
  await page.getByRole('button', { name: 'Open spring roast' }).click();
  const details = page.getByRole('dialog', { name: 'spring roast' });
  await details.getByRole('textbox', { name: 'Name' }).fill('Spring roast');
  await details
    .getByRole('textbox', { name: /Default alt text/ })
    .fill('A bag of spring roast coffee beside a cup');
  await step(page, 'images-details', [details.getByRole('button', { name: 'Save' })]);
  await details.getByRole('button', { name: 'Save' }).click();
  await page.waitForTimeout(500);

  await page.goto('/app/designs');
  await page.getByRole('button', { name: 'New email design' }).click();
  const canvas = page.getByRole('main', { name: 'Email canvas' });
  await canvas.getByRole('textbox', { name: 'Heading 1 text' }).waitFor();
  await page.getByLabel('Design name').fill('April newsletter');
  await step(page, 'builder-1-blank');
  await canvas.getByRole('textbox', { name: 'Heading 1 text' }).fill('Spring is in the cup');
  await page.getByRole('button', { name: 'Add Image', exact: true }).click();
  const props = page.getByRole('complementary', { name: 'Properties' });
  await props.getByRole('button', { name: 'Choose from library' }).waitFor();
  await step(page, 'builder-2-add-image', [
    page.getByRole('button', { name: 'Add Image', exact: true }),
    props.getByRole('button', { name: 'Choose from library' }),
  ]);
  await props.getByRole('button', { name: 'Choose from library' }).click();
  const picker = page.getByRole('dialog', { name: 'Choose an image' });
  await picker.getByRole('button', { name: 'Use Spring roast' }).waitFor();
  await page.waitForTimeout(600);
  await step(page, 'builder-3-pick-image', [
    picker.getByRole('button', { name: 'Use Spring roast' }),
  ]);
  await picker.getByRole('button', { name: 'Use Spring roast' }).click();
  await page.waitForTimeout(800);
  await canvas.getByRole('textbox', { name: 'Button label' }).fill('Shop the spring roast');
  await props.getByLabel('Link', { exact: true }).fill('https://example.com/shop');
  await step(page, 'builder-4-button', [props.getByLabel('Link', { exact: true })]);

  await canvas
    .getByRole('group', { name: /^Section/ })
    .first()
    .focus();
  await props.getByLabel('Who sees this section').selectOption('some');
  await props.getByLabel('Field', { exact: true }).selectOption({ label: 'Plan' });
  await props.getByLabel('Value', { exact: true }).fill('Pro');
  await step(page, 'builder-5-show-to', [props.getByLabel('Who sees this section')]);
  await props.getByLabel('Who sees this section').selectOption('all');

  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  await page
    .frameLocator('iframe[title="Email preview"]')
    .getByText('Spring is in the cup')
    .waitFor({ timeout: 20_000 });
  await page.waitForTimeout(800);
  await step(page, 'builder-6-preview');
  await page.getByRole('button', { name: 'Back to editing' }).click();
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await step(page, 'builder-7-export');

  await page.goto('/app/templates');
  await page.getByRole('button', { name: 'Preview Product launch' }).click();
  await page.getByRole('dialog').waitFor();
  await page.waitForTimeout(2_000);
  await step(page, 'template-preview');
});

test('guide: A/B test, transactional, RSS and tracking domain', async ({ page }) => {
  test.setTimeout(120_000);
  await signUp(page, 'guide-kinds', ORG);
  const { post, patch } = api(page);
  const domain = await verifiedDomain(page, 'northwind-shop.example');
  const audience = await post('/api/audiences', { name: 'Newsletter' });
  await subscribers(page, audience);
  const ab = await post('/api/campaigns', { name: 'Autumn sale', source: { type: 'blank' } });
  await patch(`/api/campaigns/${ab}`, {
    fromName: 'Northwind Coffee',
    fromEmail: 'hello@northwind-shop.example',
    subject: '20% off everything this week',
    audienceId: audience,
  });
  await page.goto(`/app/campaigns/${ab}`);
  await page.getByLabel('Test other subject lines on a sample first').check();
  await page
    .getByLabel('Version B subject')
    .fill('{{contact.first_name|Hello}}, your autumn coffee is 20% off');
  await closeUp(
    page,
    'ab-test',
    page
      .getByLabel('Test other subject lines on a sample first')
      .locator('xpath=ancestor::fieldset[1]'),
  );

  const receipt = await post('/api/campaigns', {
    name: 'Order receipt',
    kind: 'transactional',
    source: { type: 'blank' },
  });
  await patch(`/api/campaigns/${receipt}`, {
    fromName: 'Northwind Coffee',
    fromEmail: 'orders@northwind-shop.example',
    subject: 'Your order {{data.order_id}}',
  });
  await page.goto(`/app/campaigns/${receipt}`);
  await page.getByLabel('New data field').fill('order_id');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByText('All changes saved').waitFor();
  await step(page, 'transactional', [], true);

  await page.goto('/app/campaigns');
  await page.getByRole('button', { name: 'New campaign' }).click();
  const dialog = page.getByRole('dialog', { name: 'New campaign' });
  await dialog.getByRole('radio', { name: /RSS/ }).check();
  await dialog.getByRole('textbox', { name: 'Campaign name' }).fill('Blog digest');
  await step(page, 'campaign-kinds');
  await dialog.getByRole('button', { name: 'Create campaign' }).click();
  await page.getByLabel('Feed address').fill('https://northwind.example/blog/feed.xml');
  await page.getByLabel('How often').selectOption('weekly');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByText('All changes saved').waitFor();
  await page.waitForTimeout(800);
  await closeUp(
    page,
    'rss-campaign',
    page.getByLabel('Feed address').locator('xpath=ancestor::fieldset[1]'),
  );

  await page.goto(`/app/deliverability/domains/${domain}`);
  const card = page.getByRole('heading', { name: 'Tracking domain' });
  await card.waitFor();
  await page.getByRole('button', { name: 'Set up' }).click();
  await page.getByText('CNAME').first().waitFor();
  await page.waitForTimeout(800);
  await step(page, 'tracking-domain', [], true);
});

test('guide: account, organisation, audit log and search', async ({ page }) => {
  test.setTimeout(120_000);
  await signUp(page, 'guide-account', ORG);
  const { post } = api(page);
  const audience = await post('/api/audiences', { name: 'Newsletter' });
  await subscribers(page, audience);
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByRole('dialog', { name: 'Go to a page' }).waitFor();
  await page.getByRole('combobox', { name: 'Search pages' }).fill('co');
  await step(page, 'quick-search');
  await page.keyboard.press('Escape');

  await page.goto('/app/settings/account');
  await page.getByRole('button', { name: 'Save name' }).waitFor();
  await step(page, 'account', [], true);
  const setup = page.locator('form').filter({
    has: page.getByRole('button', { name: 'Set up two-factor sign-in' }),
  });
  await setup.getByLabel('Current password').fill(PASSWORD);
  await setup.getByRole('button', { name: 'Set up two-factor sign-in' }).click();
  await page.getByLabel('Code from the app').waitFor();
  const card = page.getByLabel('Code from the app').locator('xpath=ancestor::section[1]');
  await page.waitForTimeout(500);
  if (await card.count()) await card.screenshot({ path: `${OUT}/two-factor-setup.png` });
  else await step(page, 'two-factor-setup', [page.getByLabel('Code from the app')]);
  // A key made for this test account only, which is gone with the test database.
  const key = (await page.locator('main code').first().textContent())!.replace(/\s/g, '');
  await page.getByLabel('Code from the app').fill(hotp(base32Decode(key), totpStep(Date.now())));
  await page.getByRole('button', { name: 'Turn on' }).click();
  await page.getByRole('list', { name: 'Recovery codes' }).waitFor();
  await step(page, 'two-factor-recovery', [
    page.getByRole('button', { name: 'I have saved them' }),
  ]);
  await page.getByRole('button', { name: 'I have saved them' }).click();

  await page.goto('/app/settings/organisation');
  await page.getByLabel('Organisation name').waitFor();
  await step(page, 'organisation-settings', [], true);
  await page.goto('/app/settings/audit');
  await page.getByRole('heading', { name: 'Audit log' }).waitFor();
  await page.waitForLoadState('networkidle');
  await step(page, 'audit-log', [], true);
});
