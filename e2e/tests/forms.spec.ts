import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type Page } from '@playwright/test';
import { openNav, registerViaUi, uniqueEmail, waitForEmail } from './helpers';

/** Register, add an audience (double opt-in on), and create and publish a form in the UI. */
async function publishedForm(page: Page, label: string) {
  await registerViaUi(page, {
    name: 'Fern Former',
    email: uniqueEmail(`forms-${label}`),
    organisationName: 'Forms Ltd',
  });
  await page.getByRole('heading', { name: 'Welcome, Fern' }).waitFor();
  const origin = new URL(page.url()).origin;
  const res = await page.request.post('/api/audiences', {
    data: { name: 'Newsletter', doubleOptIn: true },
    headers: { origin },
  });
  expect(res.status(), await res.text()).toBe(201);

  await openNav(page);
  await page.getByRole('link', { name: 'Forms' }).click();
  await page.getByRole('button', { name: 'New form' }).click();
  const dialog = page.getByRole('dialog', { name: 'New form' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Footer sign-up');
  // The dialog picks the first audience once the list has loaded; creating
  // before that leaves the form without one and publishing refuses it.
  await expect(dialog.getByRole('combobox', { name: 'Audience people subscribe to' })).toHaveValue(
    /.+/,
  );
  await dialog.getByRole('button', { name: 'Create form' }).click();

  // Edit the heading: the preview follows; publishing waits for the save.
  await page.getByRole('textbox', { name: 'Heading' }).fill('Get our news');
  await expect(page.getByLabel('Form preview')).toContainText('Get our news');
  // A question of our own: a contact field keeps its answers.
  await page.getByRole('button', { name: 'Multiple choice' }).click();
  await page.getByRole('textbox', { name: 'Question' }).fill('Topics');
  await page.getByRole('textbox', { name: 'Choices' }).fill('News\nOffers\nEvents');
  await page.getByRole('button', { name: 'Add question' }).click();
  await expect(page.getByLabel('Form preview')).toContainText('Topics');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('button', { name: 'Saved' })).toBeVisible();
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText('Published', { exact: true })).toBeVisible();
  const hosted = await page.getByRole('link', { name: /\/f\/[A-Za-z0-9]{16}$/ }).textContent();
  return { origin, hosted: hosted!.trim(), publicId: hosted!.trim().split('/').pop()! };
}

async function confirmFromEmail(page: Page, address: string) {
  const email = await waitForEmail(address, /Confirm your subscription to Forms Ltd/);
  const link = email.text.match(/https?:\/\/[^\s/]+(\/f\/confirm\/[A-Za-z0-9_%-]+)/)?.[1];
  expect(link).toBeTruthy();
  await page.goto(link!);
  // Opening the link changes nothing; the button confirms.
  await expect(page.getByRole('heading', { name: 'Confirm your subscription' })).toBeVisible();
  await page.getByRole('button', { name: 'Confirm subscription' }).click();
  await expect(page.getByRole('heading', { name: 'Subscription confirmed' })).toBeVisible();
}

async function subscriptionOf(page: Page, origin: string, address: string) {
  await page.goto(`${origin}/app/contacts`);
  const list = (await (
    await page.request.get(`/api/contacts?search=${encodeURIComponent(address)}`)
  ).json()) as { items: Array<{ id: string; email: string }> };
  const found = list.items.find((c) => c.email === address);
  if (!found) return null;
  const detail = (await (await page.request.get(`/api/contacts/${found.id}`)).json()) as {
    subscriptions: Array<{ status: string }>;
  };
  return detail.subscriptions[0]?.status ?? null;
}

test('a hosted form page signs someone up with double opt-in', async ({ page }) => {
  const { origin, hosted } = await publishedForm(page, 'hosted');
  const address = uniqueEmail('visitor');

  await page.goto(hosted);
  await expect(page.getByRole('heading', { name: 'Get our news' })).toBeVisible();
  // People take longer than the 2-second bot check.
  await page.waitForTimeout(2_200);
  await page.getByRole('textbox', { name: 'Email address' }).fill(address);
  await page.getByRole('textbox', { name: /First name/ }).fill('Vic');
  await page.getByRole('checkbox', { name: 'News' }).check();
  await page.getByRole('checkbox', { name: 'Events' }).check();
  await page.getByRole('button', { name: 'Subscribe' }).click();
  await expect(page.getByRole('status')).toContainText('check your inbox');

  expect(await subscriptionOf(page, origin, address)).toBe('pending');
  await confirmFromEmail(page, address);
  expect(await subscriptionOf(page, origin, address)).toBe('subscribed');
  await page.getByRole('link', { name: /Vic/ }).click();
  await expect(page.getByRole('textbox', { name: 'Topics' })).toHaveValue('News, Events');
});

test('the embed script works on another website', async ({ page }) => {
  const { origin, publicId } = await publishedForm(page, 'embed');
  const address = uniqueEmail('shopper');

  // A third-party site on its own origin, with the embed code pasted in. It
  // runs on loopback like the app under test: Chrome refuses loopback
  // resources to pages from other address spaces (Private Network Access); in
  // production the API is a public HTTPS host, so that check does not apply.
  const html = `<!doctype html><html lang="en"><head><title>Shop</title>
<style>input{border:5px solid red}</style></head><body><h1>Our shop</h1>
<div data-mailora-form="${publicId}"></div>
<script src="${origin}/api/f/embed.js" async></script></body></html>`;
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await page.goto(`http://127.0.0.1:${port}/`);
    const form = page.locator(`[data-mailora-form="${publicId}"]`);
    // Playwright locators pierce the open Shadow DOM.
    await expect(form.getByRole('heading', { name: 'Get our news' })).toBeVisible();
    const input = form.getByRole('textbox', { name: 'Email address' });
    // The shop's CSS does not reach inside the form.
    await expect(input).not.toHaveCSS('border-top-width', '5px');
    await input.fill(address);
    await form.getByRole('checkbox', { name: 'Offers' }).check();
    await form.getByRole('button', { name: 'Subscribe' }).click();
    await expect(form.getByRole('status')).toContainText('check your inbox');

    await confirmFromEmail(page, address);
    expect(await subscriptionOf(page, origin, address)).toBe('subscribed');
  } finally {
    server.close();
  }
});

test('the pop-up keeps keyboard focus inside until closed (AUD-229)', async ({ page }) => {
  const { origin, publicId } = await publishedForm(page, 'popup');
  const html = `<!doctype html><html lang="en"><head><title>Blog</title></head><body>
<h1>Our blog</h1><a href="#after">A link on the page</a>
<script src="${origin}/api/f/embed.js" data-mailora-popup="${publicId}" async></script>
</body></html>`;
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await page.goto(`http://127.0.0.1:${port}/`);
    const dialog = page.getByRole('dialog');
    // Opens after the form's delay (a few seconds by default).
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    const email = dialog.getByRole('textbox', { name: 'Email address' });
    await expect(email).toBeFocused();
    // Tab past the last control comes back to the first, never to the page behind.
    for (let i = 0; i < 12; i += 1) {
      await page.keyboard.press('Tab');
      await expect(page.getByRole('link', { name: 'A link on the page' })).not.toBeFocused();
    }
    const close = dialog.getByRole('button', { name: 'Close' });
    await close.focus();
    await page.keyboard.press('Shift+Tab');
    await expect(close).not.toBeFocused();
    await expect(page.getByRole('link', { name: 'A link on the page' })).not.toBeFocused();
    await email.focus();
    await page.keyboard.press('Shift+Tab');
    await expect(email).not.toBeFocused();
    await expect(page.getByRole('link', { name: 'A link on the page' })).not.toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  } finally {
    server.close();
  }
});
