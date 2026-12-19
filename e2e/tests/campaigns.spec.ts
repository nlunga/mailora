import { expect, test, type Page } from '@playwright/test';
import { openNav, registerViaUi, uniqueEmail, waitForEmail } from './helpers';

/** An audience with one subscribed contact, and an email whose button has a link. */
async function seed(page: Page): Promise<string> {
  const origin = new URL(page.url()).origin;
  const post = async (url: string, data: unknown) => {
    const res = await page.request.post(url, { data, headers: { origin } });
    expect(res.status(), await res.text()).toBe(201);
    return ((await res.json()) as { id: string }).id;
  };
  const audience = await post('/api/audiences', { name: 'Newsletter' });
  const reader = uniqueEmail('reader');
  await post('/api/contacts', {
    email: reader,
    firstName: 'Rae',
    subscriptions: [{ audienceId: audience, status: 'subscribed' }],
    consentAttested: true,
  });
  const design = await post('/api/designs', { name: 'Ready email' });
  const detail = (await (await page.request.get(`/api/designs/${design}`)).json()) as {
    revision: number;
    document: {
      rows: Array<{ columns: Array<{ blocks: Array<{ type: string; href?: string }> }> }>;
    };
  };
  for (const row of detail.document.rows)
    for (const col of row.columns)
      for (const block of col.blocks)
        if (block.type === 'button') block.href = 'https://example.com';
  const saved = await page.request.put(`/api/designs/${design}`, {
    data: { revision: detail.revision, document: detail.document },
    headers: { origin },
  });
  expect(saved.status(), await saved.text()).toBe(200);
  return reader;
}

const BROWSER =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

test('compose, check, test, schedule, send a campaign, and unsubscribe from it', async ({
  page,
}) => {
  const email = uniqueEmail('campaigns');
  await registerViaUi(page, { name: 'Casey Campaigner', email, organisationName: 'Acme Ltd' });
  await page.getByRole('heading', { name: 'Welcome, Casey' }).waitFor();
  const reader = await seed(page);

  await openNav(page);
  await page.getByRole('link', { name: 'Campaigns', exact: true }).click();
  await page.getByRole('button', { name: 'New campaign' }).click();
  const dialog = page.getByRole('dialog', { name: 'New campaign' });
  await dialog.getByRole('textbox', { name: 'Campaign name' }).fill('March news');
  await dialog
    .getByRole('combobox', { name: 'Start from' })
    .selectOption({ label: 'Your email: Ready email' });
  await dialog.getByRole('button', { name: 'Create campaign' }).click();
  await page.getByRole('heading', { name: 'March news' }).waitFor();

  // The checks say what is missing.
  await expect(page.getByText('Enter the sender name.').first()).toBeVisible();
  await page.getByRole('textbox', { name: 'Sender name' }).fill('Acme');
  await page.getByRole('textbox', { name: 'Sender email' }).fill('news@acme.example');
  await page.getByRole('textbox', { name: 'Subject' }).fill('Hi {{contact.first_name|there}}');
  await page.getByRole('combobox', { name: 'Audience' }).selectOption({ label: 'Newsletter' });
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('All changes saved')).toBeVisible();
  await expect(page.getByText('Ready to send.')).toBeVisible();
  await expect(page.getByText(/^1\s+recipient/)).toBeVisible();

  // A test email reaches the member, personalised with their name.
  await page.getByRole('button', { name: 'Send test' }).click();
  await expect(page.getByText(/Test on its way to 1 person/)).toBeVisible();
  const test = await waitForEmail(email, /^\[Test\]/);
  expect(test.subject).toBe('[Test] Hi Casey');

  // Schedule for later: the email becomes view only.
  await page.getByRole('radio', { name: 'Schedule' }).check();
  await page.getByRole('button', { name: 'Schedule campaign…' }).click();
  const confirm = page.getByRole('dialog', { name: 'Schedule this campaign?' });
  await confirm.getByRole('checkbox', { name: 'Yes, send to 1 person' }).check();
  await confirm.getByRole('button', { name: 'Schedule' }).click();
  await expect(page.getByText(/Scheduled for/)).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Subject' })).toBeDisabled();
  await page.getByRole('link', { name: 'View email' }).click();
  await expect(page.getByText('Campaign scheduled or sent: view only')).toBeVisible();
  await page.getByRole('link', { name: 'Back to the campaign' }).click();

  // Unschedule, then send now: the worker queues it and delivers it.
  await page.getByRole('button', { name: 'Unschedule' }).click();
  await expect(page.getByRole('textbox', { name: 'Subject' })).toBeEnabled();
  await page.getByRole('button', { name: 'Send campaign…' }).click();
  const sendNow = page.getByRole('dialog', { name: 'Send this campaign?' });
  await sendNow.getByRole('checkbox', { name: 'Yes, send to 1 person' }).check();
  await sendNow.getByRole('button', { name: 'Send now' }).click();
  // The page follows delivery by itself.
  await expect(page.getByText(/Sent to 1 of 1 recipients/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(reader)).toBeVisible();

  // The contact received it, personalised, with one-click unsubscribe headers.
  const delivered = await waitForEmail(reader, /^Hi Rae$/);
  expect(delivered.listUnsubscribePost).toBe('List-Unsubscribe=One-Click');
  expect(delivered.listUnsubscribe).toMatch(/^<http:\/\/localhost:\d+\/api\/unsubscribe\/[\w-]+>$/);

  // Opening it (images on) and clicking a link are recorded and reported.
  const pixel = delivered.html.match(/<img src="(https?:\/\/[^"]+\/api\/t\/o\/[\w-]+\.gif)"/)?.[1];
  expect(pixel).toBeTruthy();
  const opened = await page.request.get(pixel!, { headers: { 'user-agent': BROWSER } });
  expect(opened.headers()['content-type']).toBe('image/gif');
  const tracked = delivered.html.match(/href="(https?:\/\/[^"]+\/api\/t\/c\/[\w-]+\/\d+)"/)?.[1];
  expect(tracked).toBeTruthy();
  const clicked = await page.request.get(tracked!, {
    headers: { 'user-agent': BROWSER },
    maxRedirects: 0,
  });
  expect(clicked.status()).toBe(302);
  expect(clicked.headers().location).toMatch(/^https?:\/\//);
  await page.goto(`/app/campaigns`);
  await page.getByRole('link', { name: 'March news' }).click();
  // A report refreshes on view once its figures are 15 s old, so reload
  // until the open shows. The open counts as a person; the click came
  // seconds after delivery, as a link scanner's would, so it is measured but
  // not counted as a person.
  const report = page.getByRole('region', { name: 'Report' });
  await expect(async () => {
    await page.reload();
    await expect(report.getByText('1 person', { exact: true })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 40_000, intervals: [3_000] });
  await expect(report.getByText('0 people · 0.0% of openers')).toBeVisible();
  await expect(report.getByText(/^https:\/\/example\.com\/?$/)).toBeVisible();
  await page.goto(`/app`);
  await expect(page.getByRole('region', { name: 'Key figures' })).toBeVisible();

  // The footer link opens a page that asks before unsubscribing.
  const footer = delivered.text.match(/https?:\/\/[^\s/]+(\/unsubscribe\/[\w-]+)/)?.[1];
  expect(footer).toBeTruthy();
  await page.goto(footer!);
  await expect(page.getByText('Acme Ltd – Newsletter')).toBeVisible();
  await page.getByRole('button', { name: 'Unsubscribe' }).click();
  await expect(page.getByRole('heading', { name: 'You’re unsubscribed' })).toBeVisible();

  // One-click (as a mail client does it) is harmless afterwards, and the
  // campaign counts the unsubscribe.
  const oneClick = delivered.listUnsubscribe!.slice(1, -1);
  const res = await page.request.post(oneClick, {
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    data: 'List-Unsubscribe=One-Click',
  });
  expect(res.status()).toBe(200);
  await page.goto('/app/campaigns');
  await page.getByRole('link', { name: 'March news' }).click();
  await expect(page.getByText(/Sent to 1 of 1 recipients/)).toBeVisible();
  await expect(page.getByText('Unsubscribed from this email')).toBeVisible();
});
