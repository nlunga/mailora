import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { capturePage, signUp, openNav, uniqueEmail, waitForEmail } from './helpers';

/**
 * Screenshots of the modules the user manual and campaign guide cover that
 * the other screenshot runs do not: deliverability, sending a campaign and
 * its report, reports, automations, forms, integrations and billing. Every
 * screen is the real application driven through its UI or its own API.
 * Run with: npm run e2e:screenshots
 */
const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../docs/screenshots');

const BROWSER =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

function api(page: Page) {
  const origin = () => new URL(page.url()).origin;
  return {
    async post(url: string, data: unknown): Promise<string> {
      const res = await page.request.post(url, { data, headers: { origin: origin() } });
      expect(res.status(), await res.text()).toBe(201);
      return ((await res.json()) as { id: string }).id;
    },
    async patch(url: string, data: unknown): Promise<void> {
      const res = await page.request.patch(url, { data, headers: { origin: origin() } });
      expect(res.status(), await res.text()).toBeLessThan(300);
    },
    /** Give every button in a design a link, as a designer would. */
    async linkButtons(designId: string): Promise<void> {
      const detail = (await (await page.request.get(`/api/designs/${designId}`)).json()) as {
        revision: number;
        document: {
          rows: Array<{ columns: Array<{ blocks: Array<{ type: string; href?: string }> }> }>;
        };
      };
      for (const row of detail.document.rows)
        for (const col of row.columns)
          for (const block of col.blocks)
            if (block.type === 'button') block.href = 'https://example.com/spring';
      const saved = await page.request.put(`/api/designs/${designId}`, {
        data: { revision: detail.revision, document: detail.document },
        headers: { origin: origin() },
      });
      expect(saved.status(), await saved.text()).toBe(200);
    },
  };
}

/**
 * Records a sending domain as verified, standing in for the DNS check: E2E has
 * no real DNS, so the published DKIM record can never be found. The domain keeps
 * its generated DKIM key, so mail from it is signed exactly as in production.
 */
async function markDomainVerified(domain: string, ownerEmail: string) {
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_MIGRATION_URL });
  await db.connect();
  try {
    const res = await db.query(
      `update sending_domains d set dkim_status = 'verified', verified_at = now(),
              last_checked_at = now(), updated_at = now(),
              provider_status = case when provider_status = 'pending' then 'not_applicable'
                                     else provider_status end
        where d.domain = $1 and d.organisation_id in (
          select m.organisation_id from memberships m
          join users u on u.id = m.user_id where u.email = $2)`,
      [domain, ownerEmail],
    );
    expect(res.rowCount).toBe(1);
  } finally {
    await db.end();
  }
}

test('capture deliverability, campaign sending and report screenshots', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  const ownerEmail = await signUp(page, 'send-shots');
  const { post, patch, linkButtons } = api(page);

  // A sending domain: the records to publish. There is no real DNS here, so
  // the check ends "not found" (or "could not check"), as it would before
  // the record is published.
  await page.goto('/app/deliverability');
  await page.getByLabel('Domain').fill('analytical.example');
  await page.getByRole('button', { name: 'Add domain' }).click();
  await page.getByRole('heading', { name: 'analytical.example' }).waitFor();
  await page
    .getByText(/^(DKIM record not found|Could not check)$/)
    .first()
    .waitFor({ timeout: 30_000 });
  await capturePage(page, `${OUT}/deliverability/domain-records.png`);
  // From here on the domain counts as verified (see markDomainVerified), so the
  // campaign sends signed from it, as production requires.
  await markDomainVerified('analytical.example', ownerEmail);

  // An audience of six, and a campaign from the library's newsletter.
  const audience = await post('/api/audiences', {
    name: 'Customers',
    description: 'People who bought from us',
  });
  const people = ['Grace', 'Alan', 'Katherine', 'Edsger', 'Barbara', 'Margaret'];
  const addresses: string[] = [];
  for (const firstName of people) {
    const email = uniqueEmail(firstName.toLowerCase());
    addresses.push(email);
    await post('/api/contacts', {
      email,
      firstName,
      subscriptions: [{ audienceId: audience, status: 'subscribed' }],
      consentAttested: true,
    });
  }
  const design = await post('/api/designs', { name: 'Spring email' });
  await linkButtons(design);
  const campaign = await post('/api/campaigns', {
    name: 'Spring news',
    source: { type: 'design', id: design },
  });
  await patch(`/api/campaigns/${campaign}`, {
    fromName: 'Analytical Engines',
    fromEmail: 'news@analytical.example',
    subject: 'Spring news for {{contact.first_name|you}}',
    audienceId: audience,
  });

  await page.goto(`/app/campaigns/${campaign}`);
  await page.getByText(/6\s+recipients/).waitFor();

  // A test email to the owner.
  const testCard = page.locator('div').filter({
    has: page.getByRole('heading', { name: 'Send a test', exact: true }),
  });
  await page.getByRole('button', { name: 'Send test' }).click();
  await page.getByText(/Test on its way to 1 person/).waitFor();
  await testCard.last().screenshot({ path: `${OUT}/campaigns/send-test.png` });

  // The schedule confirmation, then cancelled: the campaign is sent now instead.
  await page.getByRole('radio', { name: 'Schedule' }).check();
  await page.getByRole('button', { name: 'Schedule campaign…' }).click();
  const confirm = page.getByRole('dialog', { name: 'Schedule this campaign?' });
  await confirm.getByRole('checkbox', { name: 'Yes, send to 6 people' }).waitFor();
  await page.screenshot({ path: `${OUT}/campaigns/schedule-dialog.png` });
  await page.keyboard.press('Escape');
  await confirm.waitFor({ state: 'hidden' });

  await page.getByRole('radio', { name: 'Send now' }).check();
  await page.getByRole('button', { name: 'Send campaign…' }).click();
  const sendNow = page.getByRole('dialog', { name: 'Send this campaign?' });
  await sendNow.getByRole('checkbox', { name: 'Yes, send to 6 people' }).check();
  await sendNow.getByRole('button', { name: 'Send now' }).click();
  await page.getByText(/Sent to 6 of 6 recipients/).waitFor({ timeout: 60_000 });

  // Real engagement through the emails' own tracking links: four people open
  // it, two click (more than 10 s after sending, so they count as people,
  // not link scanners), one unsubscribes with one click.
  const received = [];
  for (const [i, address] of addresses.entries()) {
    received.push(await waitForEmail(address, new RegExp(`^Spring news for ${people[i]}$`)));
  }
  await page.waitForTimeout(11_000);
  for (const [i, email] of received.entries()) {
    if (i < 4) {
      const pixel = email.html.match(/<img src="(https?:\/\/[^"]+\/api\/t\/o\/[\w-]+\.gif)"/)?.[1];
      expect(pixel).toBeTruthy();
      await page.request.get(pixel!, { headers: { 'user-agent': BROWSER } });
    }
    if (i < 2) {
      const link = email.html.match(/href="(https?:\/\/[^"]+\/api\/t\/c\/[\w-]+\/\d+)"/)?.[1];
      expect(link).toBeTruthy();
      await page.request.get(link!, { headers: { 'user-agent': BROWSER }, maxRedirects: 0 });
    }
  }
  const unsubscribe = received[5]!.listUnsubscribe?.match(/<(https?:\/\/[^>]+)>/)?.[1];
  expect(unsubscribe).toBeTruthy();
  const one = await page.request.post(unsubscribe!, {
    form: { 'List-Unsubscribe': 'One-Click' },
  });
  expect(one.status()).toBeLessThan(300);

  // The report refreshes on view once its figures are 15 s old.
  const report = page.getByRole('region', { name: 'Report' });
  await expect(async () => {
    await page.reload();
    await expect(report.getByText('4 people', { exact: true })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 60_000, intervals: [3_000] });
  await report.scrollIntoViewIfNeeded();
  await page.waitForTimeout(500); // charts
  await report.screenshot({ path: `${OUT}/campaigns/campaign-report.png` });
  await capturePage(page, `${OUT}/campaigns/campaign-sent.png`);

  await page.goto('/app/campaigns');
  await page.getByRole('link', { name: 'Spring news' }).waitFor();
  await page.screenshot({ path: `${OUT}/campaigns/campaign-list-sent.png` });

  await page.goto('/app/analytics');
  await page.getByRole('heading', { name: 'Reports', exact: true }).waitFor();
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(500); // charts
  await capturePage(page, `${OUT}/analytics/reports.png`);

  await page.goto('/app/deliverability');
  await page.getByRole('heading', { name: 'Deliverability', exact: true }).waitFor();
  await page.getByRole('link', { name: 'analytical.example' }).waitFor();
  await page.waitForLoadState('networkidle');
  await capturePage(page, `${OUT}/deliverability/deliverability-overview.png`);
});

test('capture automation screenshots', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const ownerEmail = await signUp(page, 'automation-shots');
  const { post, linkButtons } = api(page);
  // The sender's domain (its own: an organisation cannot send from a domain
  // another one has verified), verified once its first DNS check has run (a check
  // finishing later would undo the stand-in).
  const domainId = await post('/api/sending-domains', { domain: 'lovelace.example' });
  await expect
    .poll(
      async () =>
        (
          (await (await page.request.get(`/api/sending-domains/${domainId}`)).json()) as {
            lastCheckedAt: string | null;
          }
        ).lastCheckedAt,
      { timeout: 30_000 },
    )
    .not.toBeNull();
  await markDomainVerified('lovelace.example', ownerEmail);
  const audience = await post('/api/audiences', { name: 'Newsletter' });
  await post('/api/tags', { name: 'Welcomed' });

  await openNav(page);
  await page.getByRole('link', { name: 'Automations', exact: true }).click();
  await page.getByRole('button', { name: 'New automation' }).click();
  const dialog = page.getByRole('dialog', { name: 'New automation' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Welcome series');
  await dialog.getByRole('button', { name: 'Create automation' }).click();
  const workflow = page.getByLabel('Workflow', { exact: true });
  await workflow.getByText('When someone subscribes to the audience').waitFor();

  await page.getByRole('button', { name: 'Add a step at the start' }).click();
  await page.getByRole('menuitem', { name: 'Send email' }).click();
  await page.getByRole('heading', { name: 'Send email' }).waitFor();
  await page
    .getByRole('textbox', { name: 'Subject' })
    .fill('Welcome, {{contact.first_name|there}}');
  await page.getByRole('textbox', { name: 'Sender name' }).fill('Analytical Engines');
  await page.getByRole('textbox', { name: 'Sender email' }).fill('hello@lovelace.example');
  await page.getByRole('button', { name: 'Save email settings' }).click();
  await expect(page.getByRole('button', { name: 'Save email settings' })).toBeDisabled();

  const id = page.url().split('/').pop()!;
  const automation = (await (await page.request.get(`/api/automations/${id}`)).json()) as {
    emails: Array<{ designId: string }>;
  };
  await linkButtons(automation.emails[0]!.designId);
  await page.reload();
  await workflow.getByRole('button', { name: /^Send email/ }).click();
  await page.getByRole('button', { name: 'Save email settings' }).waitFor();
  await page.evaluate('window.scrollTo(0, 0)');
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/automations/automation-step.png` });
  await page.getByRole('button', { name: 'Close step settings' }).click();

  await page.getByRole('button', { name: /^Add a step after “Welcome/ }).click();
  await page.getByRole('menuitem', { name: 'Wait' }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'Close step settings' }).click();
  await page.getByRole('button', { name: /^Add a step after “Wait/ }).click();
  await page.getByRole('menuitem', { name: 'Add tag' }).click();
  await workflow.getByText('Add “Welcomed”').waitFor();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'Close step settings' }).click();
  await page.getByText(/^Ready to publish/).waitFor();
  await page.getByRole('button', { name: 'Publish' }).click();
  await page.getByText('Active', { exact: true }).waitFor();

  // Two subscribers enter it.
  for (const firstName of ['Grace', 'Alan']) {
    await post('/api/contacts', {
      email: uniqueEmail(firstName.toLowerCase()),
      firstName,
      subscriptions: [{ audienceId: audience, status: 'subscribed' }],
      consentAttested: true,
    });
  }
  await expect(async () => {
    await page.reload();
    await expect(workflow.getByText(/2 here now/).first()).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 40_000, intervals: [3_000] });
  await capturePage(page, `${OUT}/automations/automation-editor.png`);

  await page.getByRole('button', { name: 'History' }).click();
  await page.getByRole('link', { name: 'Grace' }).waitFor({ timeout: 20_000 });
  await page.mouse.move(0, 0);
  await page.waitForTimeout(400); // the tab buttons' colour transition
  await page.screenshot({ path: `${OUT}/automations/automation-history.png` });

  await page.goto('/app/automations');
  await page.getByRole('link', { name: 'Welcome series' }).waitFor();
  await page.screenshot({ path: `${OUT}/automations/automations-list.png` });
});

test('capture form screenshots', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUp(page, 'form-shots');
  const { post } = api(page);
  await post('/api/audiences', { name: 'Newsletter', doubleOptIn: true });

  await openNav(page);
  await page.getByRole('link', { name: 'Forms' }).click();
  await page.getByRole('button', { name: 'New form' }).click();
  const dialog = page.getByRole('dialog', { name: 'New form' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Website sign-up');
  await dialog.getByRole('button', { name: 'Create form' }).click();
  await page.getByRole('textbox', { name: 'Heading' }).fill('Get our monthly news');
  await expect(page.getByLabel('Form preview')).toContainText('Get our monthly news');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByRole('button', { name: 'Saved' }).waitFor();
  await page.getByRole('button', { name: 'Publish' }).click();
  await page.getByText('Published', { exact: true }).waitFor();
  // The top of a long page: fields and preview, large enough to read.
  await page.setViewportSize({ width: 1440, height: 1200 });
  await page.screenshot({ path: `${OUT}/forms/form-editor.png` });
  await page.setViewportSize({ width: 1440, height: 900 });
  const hosted = (await page
    .getByRole('link', { name: /\/f\/[A-Za-z0-9]{16}$/ })
    .textContent())!.trim();

  // A visitor signs up on the hosted page, on a phone.
  const visitor = await page
    .context()
    .browser()!
    .newContext({
      viewport: { width: 390, height: 844 },
    });
  const phone = await visitor.newPage();
  await phone.goto(hosted);
  await phone.getByRole('heading', { name: 'Get our monthly news' }).waitFor();
  await phone.screenshot({ path: `${OUT}/forms/hosted-form-mobile.png` });
  await visitor.close();

  await page.goto('/app/forms');
  await page.getByRole('link', { name: 'Website sign-up' }).waitFor();
  await page.screenshot({ path: `${OUT}/forms/forms-list.png` });
});

test('capture integration screenshots', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await signUp(page, 'integration-shots');
  await openNav(page);
  await page.getByRole('link', { name: 'Integrations' }).click();

  await page.getByRole('button', { name: 'New API key' }).click();
  const keyDialog = page.getByRole('dialog', { name: 'New API key' });
  await keyDialog.getByRole('textbox', { name: 'Name' }).fill('Online shop');
  await keyDialog.getByLabel('Create, change and delete contacts').check();
  await keyDialog.getByLabel('Send orders and abandoned carts').check();
  await page.screenshot({ path: `${OUT}/integrations/new-api-key.png` });
  await keyDialog.getByRole('button', { name: 'Create key' }).click();
  const shown = page.getByRole('dialog', { name: 'Copy your API key' });
  const key = (await shown.locator('code').textContent())!.trim();
  await shown.getByRole('button', { name: 'I have copied it' }).click();

  // One real call, so the request log has an entry.
  const created = await page.context().request.post('/api/v1/contacts', {
    headers: { authorization: `Bearer ${key}`, cookie: '' },
    data: { email: 'shopper@example.org' },
  });
  expect(created.status(), await created.text()).toBe(201);

  await page.getByRole('button', { name: 'New webhook' }).click();
  const hookDialog = page.getByRole('dialog', { name: 'New webhook' });
  await hookDialog.getByRole('textbox', { name: 'Address' }).fill('https://example.com/mailora');
  await hookDialog.getByRole('button', { name: 'Add webhook' }).click();
  await page
    .getByRole('dialog', { name: 'Copy your signing secret' })
    .getByRole('button', { name: 'I have copied it' })
    .click();
  await page.reload();
  await page.getByText('POST /api/v1/contacts').waitFor();
  await capturePage(page, `${OUT}/integrations/integrations.png`);

  await page.getByRole('link', { name: 'https://example.com/mailora' }).click();
  await page.getByRole('button', { name: 'Send test' }).waitFor();
  await capturePage(page, `${OUT}/integrations/webhook-detail.png`);
});

test('capture billing screenshots', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  // Named "Free plan …" so the test database starts it on Free, as a real
  // organisation would be.
  const email = await signUp(page, 'billing-shots', 'Free plan Analytical Engines');
  // The prefix has done its job (the plan is chosen when the organisation is
  // created); drop it so the screens show an ordinary name.
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_MIGRATION_URL });
  await db.connect();
  try {
    await db.query(
      `update organisations set name = 'Analytical Engines'
        where id in (select m.organisation_id from memberships m
                     join users u on u.id = m.user_id where u.email = $1)`,
      [email],
    );
  } finally {
    await db.end();
  }
  await page.goto('/app/settings/billing');
  await page.getByRole('progressbar', { name: 'Contacts' }).waitFor();
  await capturePage(page, `${OUT}/billing/billing-free.png`);

  // The development payment page stands in for Paystack (never in production).
  await page.getByRole('button', { name: 'Choose Starter' }).click();
  await page.getByRole('button', { name: 'Approve payment' }).click();
  await page.getByText('Your current plan').waitFor();
  await page.getByText(/renews on/).waitFor();
  await capturePage(page, `${OUT}/billing/billing-subscribed.png`);

  const receipt = await waitForEmail(email, /Payment received: MLR-\d{6}/);
  const number = /MLR-\d{6}/.exec(receipt.subject)![0];
  await page.getByRole('link', { name: number }).click();
  await page.getByRole('button', { name: 'Print or save as PDF' }).waitFor();
  await capturePage(page, `${OUT}/billing/invoice.png`);
});
