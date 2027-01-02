/* eslint-disable no-console -- progress and skipped screens are reported while it runs */
/// <reference lib="dom" />
import { expect, test, type Browser, type Page } from '@playwright/test';
import pg from 'pg';
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { base32Decode, hotp, newTotpSecret, totpStep } from '../../apps/api/src/lib/totp';
import { capturePage, signUp, uniqueEmail, waitForEmail } from './helpers';

/**
 * Every screen of the app, with dummy data, at desktop, tablet and mobile
 * sizes, plus the navigation open, for a UI/UX redesign. Not documentation:
 * the files go to ui-screenshots/ (ignored by git).
 *
 * Run with:
 *   npx playwright test -c e2e/playwright.config.ts --project=screenshots redesign-screenshots
 */
const OUT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
  process.env.SCREENSHOT_DIR ?? 'ui-screenshots',
);

const SIZES = {
  desktop: { width: 1440, height: 900 },
  tablet: { width: 820, height: 1180 },
  mobile: { width: 390, height: 844 },
} as const;
type Size = keyof typeof SIZES;

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

const PEOPLE: Array<[string, string]> = [
  ['Amara', 'Okafor'],
  ['Liam', 'Chen'],
  ['Sofia', 'Rossi'],
  ['Noah', 'Müller'],
  ['Zanele', 'Dlamini'],
  ['Mateo', 'García'],
  ['Aisha', 'Khan'],
  ['Oliver', 'Smith'],
  ['Yuki', 'Tanaka'],
  ['Thabo', 'Nkosi'],
  ['Emma', 'Johansson'],
  ['Lucas', 'Silva'],
  ['Priya', 'Patel'],
  ['Jack', 'Murphy'],
  ['Fatima', 'Haddad'],
  ['Ethan', 'Brown'],
  ['Chloé', 'Martin'],
  ['Kwame', 'Mensah'],
];

function file(size: Size, name: string): string {
  const dir = path.join(OUT, size);
  mkdirSync(dir, { recursive: true });
  return path.join(dir, `${name}.png`);
}

/** Load a page and wait for its data, then capture it full height at every size. */
async function shoot(
  page: Page,
  url: string,
  name: string,
  sizes: readonly Size[] = ['desktop', 'tablet', 'mobile'],
) {
  for (const size of sizes) {
    await page.setViewportSize(SIZES[size]);
    try {
      await page.goto(url);
      await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
      await page
        .getByText(/^Loading/)
        .first()
        .waitFor({ state: 'hidden', timeout: 10_000 })
        .catch(() => undefined);
      await page.waitForTimeout(600); // charts and transitions
      await page.mouse.move(0, 0);
      await capturePage(page, file(size, name));
    } catch (err) {
      console.warn(`could not capture ${name} (${size}): ${(err as Error).message.split('\n')[0]}`);
    }
  }
}

/** The navigation itself: the sidebar on wide screens, the drawer opened on small ones. */
async function shootNav(page: Page, url: string, prefix: string) {
  for (const size of Object.keys(SIZES) as Size[]) {
    await page.setViewportSize(SIZES[size]);
    await page.goto(url);
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
    await page.waitForTimeout(400);
    const toggle = page.getByRole('button', { name: 'Open navigation' });
    try {
      if (await toggle.isVisible()) {
        await toggle.click();
        await page.waitForTimeout(500);
        await page.screenshot({ path: file(size, `${prefix}-nav-open`) });
        const drawer = page.getByRole('dialog', { name: 'Navigation' });
        if (await drawer.isVisible()) {
          // The whole drawer, not cut at the screen's height.
          const full = await drawer.evaluate((el) => el.scrollHeight);
          await page.setViewportSize({
            width: SIZES[size].width,
            height: Math.max(SIZES[size].height, full),
          });
          await page.waitForTimeout(300);
          await drawer.screenshot({ path: file(size, `${prefix}-nav-drawer`) });
          await page.setViewportSize(SIZES[size]);
        }
      } else {
        const nav = page
          .locator('nav[aria-label="Main"], nav[aria-label="Administration"]')
          .first();
        const aside = nav.locator('xpath=ancestor::aside[1]');
        const target = (await aside.count()) ? aside : nav;
        await target.screenshot({ path: file(size, `${prefix}-nav-sidebar`) });
        await page.screenshot({ path: file(size, `${prefix}-nav-in-context`) });
      }
    } catch (err) {
      console.warn(
        `could not capture ${prefix} nav (${size}): ${(err as Error).message.split('\n')[0]}`,
      );
    }
  }
}

/**
 * A pop-up (dialog, menu, panel) at every size: load the page, open it, and
 * capture the screen as the user sees it (the pop-up over the page).
 */
async function popup(
  page: Page,
  url: string,
  name: string,
  open: (page: Page, size: Size) => Promise<void>,
  sizes: readonly Size[] = ['desktop', 'tablet', 'mobile'],
) {
  for (const size of sizes) {
    await page.setViewportSize(SIZES[size]);
    try {
      await page.goto(url);
      await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
      await page.waitForTimeout(300);
      await open(page, size);
      await page.waitForTimeout(600);
      await page.screenshot({ path: file(size, name) });
      // A dialog taller than the screen: its whole content too.
      const dialog = page.getByRole('dialog').last();
      if (await dialog.isVisible().catch(() => false)) {
        const box = await dialog.boundingBox();
        const inner = await dialog.evaluate((el) => el.scrollHeight).catch(() => 0);
        if (box && inner > box.height + 4) {
          await page.setViewportSize({ width: SIZES[size].width, height: inner + 120 });
          await page.waitForTimeout(300);
          await dialog.screenshot({ path: file(size, `${name}-full`) }).catch(() => undefined);
        }
      }
    } catch (err) {
      console.warn(`could not capture ${name} (${size}): ${(err as Error).message.split('\n')[0]}`);
    }
  }
}

/** A colourful dummy PNG drawn in the browser. */
async function dummyImage(page: Page, label: string, from: string, to: string): Promise<Buffer> {
  const base64 = await page.evaluate(
    ([label, from, to]) => {
      const c = document.createElement('canvas');
      c.width = 1200;
      c.height = 800;
      const g = c.getContext('2d')!;
      const grad = g.createLinearGradient(0, 0, 1200, 800);
      grad.addColorStop(0, from!);
      grad.addColorStop(1, to!);
      g.fillStyle = grad;
      g.fillRect(0, 0, 1200, 800);
      g.fillStyle = 'rgba(255,255,255,0.9)';
      g.font = 'bold 72px sans-serif';
      g.textAlign = 'center';
      g.fillText(label!, 600, 420);
      return c.toDataURL('image/png').split(',')[1]!;
    },
    [label, from, to],
  );
  return Buffer.from(base64, 'base64');
}

function api(page: Page) {
  const origin = () => new URL(page.url()).origin;
  const send = async (method: 'post' | 'patch' | 'put', url: string, data: unknown) => {
    const res = await page.request[method](url, { data, headers: { origin: origin() } });
    if (res.status() >= 300) {
      console.warn(
        `seed ${method.toUpperCase()} ${url} -> ${res.status()} ${(await res.text()).slice(0, 200)}`,
      );
      return null;
    }
    const body = (await res.json().catch(() => ({}))) as { id?: string };
    return body.id ?? '';
  };
  return {
    post: (url: string, data: unknown) => send('post', url, data),
    patch: (url: string, data: unknown) => send('patch', url, data),
    async get<T>(url: string): Promise<T> {
      return (await (await page.request.get(url)).json()) as T;
    },
    async linkButtons(designId: string) {
      const detail = (await (await page.request.get(`/api/designs/${designId}`)).json()) as {
        revision: number;
        document: {
          rows: Array<{ columns: Array<{ blocks: Array<{ type: string; href?: string }> }> }>;
        };
      };
      for (const row of detail.document.rows)
        for (const col of row.columns)
          for (const block of col.blocks)
            if (block.type === 'button') block.href = 'https://example.com/shop';
      await send('put', `/api/designs/${designId}`, {
        revision: detail.revision,
        document: detail.document,
      });
    },
  };
}

async function ownerDb<T>(fn: (db: pg.Client) => Promise<T>): Promise<T> {
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_MIGRATION_URL });
  await db.connect();
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}

async function publicPages(browser: Browser) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await shoot(page, '/login', '01-auth-login');
  await shoot(page, '/register', '02-auth-register');
  await shoot(page, '/forgot-password', '03-auth-forgot-password');
  await shoot(page, '/reset-password?token=not-a-real-token', '04-auth-reset-password');
  await shoot(page, '/verify-email', '05-auth-verify-email');
  await shoot(page, '/invite?token=not-a-real-token', '06-auth-invitation');
  await shoot(page, '/unsubscribe/test', '07-public-unsubscribe');
  await shoot(page, '/this-page-does-not-exist', '08-public-not-found');
  await ctx.close();
}

test('capture every screen for the redesign', async ({ page, browser }) => {
  test.setTimeout(30 * 60_000);
  await publicPages(browser);

  // ---- Dummy organisation ----
  await page.setViewportSize(SIZES.desktop);
  const ownerEmail = await signUp(page, 'redesign', 'Northwind Coffee Co.');
  const { post, patch, get, linkButtons } = api(page);
  // No step may hang the run: a missing control fails that step only.
  page.setDefaultTimeout(20_000);

  // A sending domain, verified (no real DNS in E2E), and one left pending.
  const domainId = await post('/api/sending-domains', { domain: 'northwind.example' });
  if (domainId) {
    await expect
      .poll(
        async () =>
          (await get<{ lastCheckedAt: string | null }>(`/api/sending-domains/${domainId}`))
            .lastCheckedAt,
        {
          timeout: 30_000,
        },
      )
      .not.toBeNull()
      .catch(() => undefined);
    await ownerDb((db) =>
      db.query(
        `update sending_domains set dkim_status = 'verified', verified_at = now(), last_checked_at = now(),
                updated_at = now(),
                provider_status = case when provider_status = 'pending' then 'not_applicable' else provider_status end
          where id = $1`,
        [domainId],
      ),
    );
  }
  await post('/api/sending-domains', { domain: 'mail.northwind-roasters.example' });

  // Audiences, tags, contacts.
  const newsletter = await post('/api/audiences', {
    name: 'Newsletter',
    description: 'Monthly coffee news and offers',
  });
  const customers = await post('/api/audiences', {
    name: 'Customers',
    description: 'People who bought from the shop',
  });
  await post('/api/audiences', {
    name: 'Wholesale partners',
    description: 'Cafés and restaurants',
    doubleOptIn: true,
  });
  const coffeeLover = await post('/api/tags', { name: 'Coffee lover' });
  await post('/api/tags', { name: 'Wholesale' });
  await post('/api/tags', { name: 'VIP' });

  const sentAudience = await post('/api/audiences', {
    name: 'Early adopters',
    description: 'First customers',
  });
  const sendTo: string[] = [];
  const contactIds: string[] = [];
  for (const [i, [firstName, lastName]] of PEOPLE.entries()) {
    const email = uniqueEmail(
      `${firstName}.${lastName}`
        .toLowerCase()
        .normalize('NFD')
        .replace(/[^a-z.]/g, ''),
    );
    const subscriptions = [
      { audienceId: newsletter, status: 'subscribed' },
      ...(i % 2 === 0 ? [{ audienceId: customers, status: 'subscribed' }] : []),
      ...(i < 8 ? [{ audienceId: sentAudience, status: 'subscribed' }] : []),
    ];
    const id =
      (await post('/api/contacts', {
        email,
        firstName,
        lastName,
        subscriptions,
        consentAttested: true,
      })) ??
      (await post('/api/contacts', { email, firstName, subscriptions, consentAttested: true }));
    if (id) contactIds.push(id);
    if (i < 8) sendTo.push(email);
  }

  // A segment.
  const segmentId = coffeeLover
    ? await post('/api/segments', {
        name: 'Coffee lovers',
        description: 'Everyone tagged as a coffee lover',
        definition: {
          match: 'all',
          groups: [{ match: 'all', conditions: [{ kind: 'tag', op: 'has', tagId: coffeeLover }] }],
        },
      })
    : null;

  // A sent campaign with real opens and clicks, and a draft.
  const design = await post('/api/designs', { name: 'Spring roast launch' });
  if (design) await linkButtons(design);
  const sentCampaign = await post('/api/campaigns', {
    name: 'Spring roast launch',
    source: { type: 'design', id: design },
  });
  if (sentCampaign) {
    await patch(`/api/campaigns/${sentCampaign}`, {
      fromName: 'Northwind Coffee',
      fromEmail: 'hello@northwind.example',
      subject: 'Our spring roast is here, {{contact.first_name|friend}}',
      audienceId: sentAudience,
    });
    try {
      await page.goto(`/app/campaigns/${sentCampaign}`);
      await page.getByRole('radio', { name: 'Send now' }).check();
      await page.getByRole('button', { name: 'Send campaign…' }).click();
      const dialog = page.getByRole('dialog', { name: 'Send this campaign?' });
      await dialog.getByRole('checkbox', { name: /^Yes, send to/ }).check();
      await dialog.getByRole('button', { name: 'Send now' }).click();
      await page.getByText(/Sent to \d+ of \d+ recipients/).waitFor({ timeout: 90_000 });
      const received = [];
      for (const email of sendTo) received.push(await waitForEmail(email, /spring roast/i, 30_000));
      await page.waitForTimeout(11_000); // past the link-scanner window
      for (const [i, email] of received.entries()) {
        if (i < 6) {
          const pixel = email.html.match(
            /<img src="(https?:\/\/[^"]+\/api\/t\/o\/[\w-]+\.gif)"/,
          )?.[1];
          if (pixel) await page.request.get(pixel, { headers: { 'user-agent': BROWSER_UA } });
        }
        if (i < 3) {
          const link = email.html.match(/href="(https?:\/\/[^"]+\/api\/t\/c\/[\w-]+\/\d+)"/)?.[1];
          if (link)
            await page.request.get(link, {
              headers: { 'user-agent': BROWSER_UA },
              maxRedirects: 0,
            });
        }
      }
      const unsub = received.at(-1)?.listUnsubscribe?.match(/<(https?:\/\/[^>]+)>/)?.[1];
      if (unsub) await page.request.post(unsub, { form: { 'List-Unsubscribe': 'One-Click' } });
      await page.waitForTimeout(16_000); // report figures refresh after 15 s
    } catch (err) {
      console.warn(`campaign send skipped: ${(err as Error).message.split('\n')[0]}`);
    }
  }
  const draftDesign = await post('/api/designs', { name: 'Summer cold brew' });
  if (draftDesign) await linkButtons(draftDesign);
  const draftCampaign = await post('/api/campaigns', {
    name: 'Summer cold brew sale',
    source: draftDesign ? { type: 'design', id: draftDesign } : { type: 'blank' },
  });
  if (draftCampaign) {
    await patch(`/api/campaigns/${draftCampaign}`, {
      fromName: 'Northwind Coffee',
      fromEmail: 'hello@northwind.example',
      subject: 'Cold brew season: 20% off this week',
      audienceId: newsletter,
    });
  }
  await post('/api/campaigns', { name: 'Holiday gift guide' });

  // An automation, a form, integrations.
  const automationId = newsletter
    ? await post('/api/automations', {
        name: 'Welcome series',
        audienceId: newsletter,
        trigger: { type: 'subscribed' },
      })
    : null;
  await post('/api/automations', {
    name: 'Win-back after 90 days',
    audienceId: customers,
    trigger: { type: 'subscribed' },
  });
  let formId: string | null = null;
  try {
    await page.setViewportSize(SIZES.desktop);
    await page.goto('/app/forms');
    await page.getByRole('button', { name: 'New form' }).click();
    const dialog = page.getByRole('dialog', { name: 'New form' });
    await dialog.getByRole('textbox', { name: 'Name' }).fill('Website sign-up');
    await dialog.getByRole('button', { name: 'Create form' }).click();
    await page.getByRole('textbox', { name: 'Heading' }).fill('Get our monthly coffee news');
    const audienceSelect = page
      .locator('select')
      .filter({ has: page.locator('option', { hasText: 'Choose an audience' }) })
      .first();
    await expect
      .poll(() => audienceSelect.locator('option').count(), { timeout: 20_000 })
      .toBeGreaterThan(1)
      .catch(() => undefined);
    const options = await audienceSelect
      .locator('option')
      .evaluateAll((os) => os.map((o) => [(o as HTMLOptionElement).value, o.textContent ?? '']));
    const pick = options.find(([, label]) => label?.startsWith('Newsletter')) ?? options[1];
    if (!pick) throw new Error(`no audience to choose: ${JSON.stringify(options)}`);
    await audienceSelect.selectOption(pick[0]!);
    await page.getByRole('button', { name: 'Save changes' }).click();
    await page.getByRole('button', { name: 'Saved' }).waitFor();
    await page.getByRole('button', { name: 'Publish' }).click();
    await page.getByText('Published', { exact: true }).waitFor();
    formId = page.url().split('/').pop()!;
  } catch (err) {
    console.warn(`form skipped: ${(err as Error).message.split('\n')[0]}`);
  }
  const webhookId = await post('/api/integrations/webhooks', {
    url: 'https://hooks.example.com/mailora',
    description: 'CRM sync',
    events: ['contact.created', 'contact.unsubscribed', 'campaign.sent'],
  });
  await post('/api/integrations/api-keys', {
    name: 'Online shop',
    scopes: ['contacts:write', 'events:write'],
  });
  const hooks = await get<Array<{ id: string }> | { endpoints?: Array<{ id: string }> }>(
    '/api/integrations/webhooks',
  );
  const webhookPage =
    webhookId || (Array.isArray(hooks) ? hooks[0]?.id : hooks.endpoints?.[0]?.id) || null;
  const receiptDesign = await post('/api/designs', { name: 'Order receipt' });
  if (receiptDesign) await linkButtons(receiptDesign);
  const transactional = await post('/api/campaigns', {
    source: receiptDesign ? { type: 'design', id: receiptDesign } : { type: 'blank' },
    name: 'Order receipt',
    kind: 'transactional',
  });
  if (transactional) {
    await patch(`/api/campaigns/${transactional}`, {
      fromName: 'Northwind Coffee',
      fromEmail: 'orders@northwind.example',
      subject: 'Your Northwind order',
    });
  }

  // Dummy images in the library.
  try {
    await page.setViewportSize(SIZES.desktop);
    await page.goto('/app/images');
    const files = [];
    for (const [name, from, to] of [
      ['Latte art', '#7c4a2d', '#e8c39e'],
      ['Spring roast', '#2f6f4e', '#c8e6a0'],
      ['Cold brew', '#1f3b73', '#8ec5fc'],
      ['Our baristas', '#8e2de2', '#f6a5c0'],
      ['Café interior', '#b8541c', '#ffd194'],
      ['Beans close-up', '#3e2723', '#a1887f'],
    ] as const) {
      files.push({
        name: `${name.toLowerCase().replace(/[^a-z]+/g, '-')}.png`,
        mimeType: 'image/png',
        buffer: await dummyImage(page, name, from, to),
      });
    }
    await page.locator('input[type="file"]').first().setInputFiles(files);
    await page
      .getByRole('button', { name: /^Open / })
      .nth(5)
      .waitFor({ timeout: 60_000 });
  } catch (err) {
    console.warn(`images skipped: ${(err as Error).message.split('\n')[0]}`);
  }

  // A team member invitation (pending).
  await post('/api/organisation/invitations', {
    email: uniqueEmail('barista'),
    role: 'campaign_manager',
  });

  // ---- The app's screens ----
  await shoot(page, '/app', '10-dashboard');
  await shootNav(page, '/app', '11-app');
  await shoot(page, '/app/contacts', '20-contacts-list');
  await shoot(page, '/app/contacts/new', '21-contacts-new');
  if (contactIds[0]) await shoot(page, `/app/contacts/${contactIds[0]}`, '22-contact-detail');
  await shoot(page, '/app/contacts/settings', '23-contacts-fields-settings');
  await shoot(page, '/app/contacts/imports', '24-contacts-imports');
  await shoot(page, '/app/audiences', '25-audiences');
  await shoot(page, '/app/segments', '26-segments-list');
  await shoot(page, '/app/segments/new', '27-segments-new');
  if (segmentId) await shoot(page, `/app/segments/${segmentId}`, '28-segment-detail');
  await shoot(page, '/app/campaigns', '30-campaigns-list');
  if (sentCampaign) await shoot(page, `/app/campaigns/${sentCampaign}`, '31-campaign-sent-report');
  if (draftCampaign) await shoot(page, `/app/campaigns/${draftCampaign}`, '32-campaign-draft');
  await shoot(page, '/app/automations', '33-automations-list');
  if (automationId) await shoot(page, `/app/automations/${automationId}`, '34-automation-editor');
  await shoot(page, '/app/forms', '35-forms-list');
  if (formId) await shoot(page, `/app/forms/${formId}`, '36-form-editor');
  await shoot(page, '/app/analytics', '40-analytics');
  await shoot(page, '/app/deliverability', '41-deliverability');
  if (domainId) await shoot(page, `/app/deliverability/domains/${domainId}`, '42-domain-detail');
  await shoot(page, '/app/designs', '50-designs');
  if (design) await shoot(page, `/app/designs/${design}/edit`, '51-email-builder');
  await shoot(page, '/app/templates', '52-templates');
  await shoot(page, '/app/brand', '53-brand-kits');
  await shoot(page, '/app/images', '54-images');
  await shoot(page, '/app/settings/account', '60-settings-account');
  await shoot(page, '/app/settings/organisation', '61-settings-organisation');
  await shoot(page, '/app/settings/team', '62-settings-team');
  await shoot(page, '/app/settings/audit', '63-settings-audit-log');
  await shoot(page, '/app/settings/integrations', '64-settings-integrations');
  if (webhookPage)
    await shoot(page, `/app/settings/integrations/webhooks/${webhookPage}`, '65-settings-webhook');
  if (transactional)
    await shoot(page, `/app/campaigns/${transactional}`, '37-campaign-transactional');
  await shoot(page, '/app/settings/billing', '66-settings-billing');
  await shoot(page, '/app/exports', '67-exports');
  await shoot(page, '/app/organisations/new', '68-organisation-new');

  // The hosted form page, as visitors see it.
  if (formId) {
    const form = await get<{ publicId?: string }>(`/api/forms/${formId}`);
    if (form.publicId) await shoot(page, `/f/${form.publicId}`, '69-public-hosted-form');
  }

  // ---- Pop-ups, menus and panels ----
  // A control that never appears or stays disabled skips that capture, not the run.
  page.setDefaultTimeout(15_000);
  const click = (name: string | RegExp) => async (p: Page) => {
    await p
      .getByRole('button', typeof name === 'string' ? { name, exact: true } : { name })
      .first()
      .click();
  };
  await popup(page, '/app/campaigns', '90-popup-new-campaign', click('New campaign'));
  if (draftCampaign) {
    const draft = `/app/campaigns/${draftCampaign}`;
    await popup(page, draft, '91-popup-campaign-preview', click('Preview'));
    await popup(page, draft, '92-popup-send-confirm', async (p) => {
      await p.getByRole('radio', { name: 'Send now' }).check();
      await p.getByRole('button', { name: 'Send campaign…' }).click();
    });
    await popup(page, draft, '93-popup-schedule-confirm', async (p) => {
      await p.getByRole('radio', { name: 'Schedule' }).check();
      await p.getByRole('button', { name: 'Schedule campaign…' }).click();
    });
  }
  if (transactional) {
    await popup(
      page,
      `/app/campaigns/${transactional}`,
      '94-popup-transactional-start',
      click('Start sending…'),
    );
  }
  await popup(page, '/app/automations', '95-popup-new-automation', click('New automation'));
  if (automationId) {
    const flow = `/app/automations/${automationId}`;
    await popup(page, flow, '96-menu-automation-add-step', click('Add a step at the start'));
    await popup(page, flow, '97-panel-automation-step', async (p) => {
      await p.getByRole('button', { name: 'Add a step at the start' }).click();
      await p.getByRole('menuitem', { name: 'Send email' }).click();
      await p.getByRole('heading', { name: 'Send email' }).waitFor();
    });
  }
  await popup(page, '/app/forms', '98-popup-new-form', click('New form'));
  await popup(page, '/app/contacts', '99-contacts-bulk-actions', async (p) => {
    const boxes = p.getByRole('checkbox');
    await boxes.nth(1).check();
    await boxes.nth(2).check();
    await boxes.nth(3).check();
  });
  await popup(page, '/app/templates', '100-popup-template-preview', click(/^Preview /));
  await popup(page, '/app/templates', '101-popup-use-template', click('Use template'));
  await popup(page, '/app/images', '102-popup-image-details', click(/^Open /));
  await popup(page, '/app/brand', '103-popup-new-brand-kit', click('New brand kit'));
  await popup(page, '/app/brand', '104-popup-image-picker', async (p) => {
    await p.getByRole('button', { name: 'New brand kit' }).click();
    await p
      .getByRole('dialog')
      .getByRole('button', { name: 'Choose from library' })
      .first()
      .click();
    await p.getByRole('dialog', { name: 'Choose an image' }).waitFor();
  });
  if (design) {
    const builder = `/app/designs/${design}/edit`;
    await popup(page, builder, '105-menu-builder-more-actions', click('More actions'));
    await popup(page, builder, '106-menu-builder-export', click('Export'));
    await popup(page, builder, '107-popup-save-as-template', async (p) => {
      await p.getByRole('button', { name: 'More actions' }).first().click();
      await p.getByRole('menuitem', { name: 'Save as template' }).click();
    });
    await popup(page, builder, '108-panel-builder-history', click('History'));
    await popup(page, builder, '109-builder-preview-mode', click('Preview'));
    await popup(page, builder, '110-panel-builder-block-selected', async (p) => {
      await p
        .getByText(/^Hello/)
        .first()
        .click();
    });
  }
  const integrations = '/app/settings/integrations';
  await popup(page, integrations, '112-popup-new-api-key', click('New API key'));
  await popup(page, integrations, '113-popup-new-webhook', click('New webhook'));
  await popup(
    page,
    integrations,
    '114-popup-copy-api-key',
    async (p) => {
      await p.getByRole('button', { name: 'New API key' }).click();
      const d = p.getByRole('dialog', { name: 'New API key' });
      await d.getByRole('textbox', { name: 'Name' }).fill('Zapier');
      await d.getByRole('checkbox').first().check();
      await d.getByRole('button', { name: /^Create/ }).click();
      await p.getByRole('dialog', { name: /^Copy your/ }).waitFor();
    },
    ['desktop'],
  );

  // ---- Admin portal: the same person made a platform administrator ----
  const secret = newTotpSecret();
  await ownerDb((db) =>
    db.query(
      `insert into platform_admins (user_id, totp_secret)
       select id, $2 from users where email = $1 on conflict do nothing`,
      [ownerEmail, base32Decode(secret)],
    ),
  );
  await page.setViewportSize(SIZES.desktop);
  await page.goto('/admin');
  await page.getByLabel('Authenticator code').waitFor();
  for (const size of Object.keys(SIZES) as Size[]) {
    await page.setViewportSize(SIZES[size]);
    await page.waitForTimeout(300);
    await page.screenshot({ path: file(size, '80-admin-code') });
  }
  await page.setViewportSize(SIZES.desktop);
  await page
    .getByLabel('Authenticator code')
    .fill(hotp(base32Decode(secret), totpStep(Date.now())));
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('heading', { name: 'Overview' }).waitFor();
  await shoot(page, '/admin', '81-admin-overview');
  await shootNav(page, '/admin', '82-admin');
  await shoot(page, '/admin/monitoring', '83-admin-monitoring');
  await shoot(page, '/admin/organisations', '84-admin-organisations');
  const orgs = await ownerDb((db) =>
    db.query<{ id: string }>(
      `select o.id from organisations o join memberships m on m.organisation_id = o.id
        join users u on u.id = m.user_id where u.email = $1 limit 1`,
      [ownerEmail],
    ),
  );
  if (orgs.rows[0]) {
    const org = `/admin/organisations/${orgs.rows[0].id}`;
    await shoot(page, org, '85-admin-organisation-detail');
    await popup(page, org, '120-popup-admin-suspend', async (p) => {
      await p.getByRole('button', { name: 'Suspend' }).click();
      await p.getByRole('dialog').getByLabel('Reason').fill('Reported for spam; under review');
    });
  }
  await shoot(page, '/admin/users', '86-admin-users');
  await shoot(page, '/admin/plans', '87-admin-plans');
  await shoot(page, '/admin/settings', '88-admin-settings');
  await shoot(page, '/admin/audit', '89-admin-audit');
});
