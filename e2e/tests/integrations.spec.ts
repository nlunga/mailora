import { expect, test } from '@playwright/test';
import { openNav, registerViaUi, uniqueEmail } from './helpers';

test('an API key made in the app works once and stops when revoked', async ({ page }) => {
  await registerViaUi(page, {
    name: 'Ivy Integrator',
    email: uniqueEmail('integrations'),
    organisationName: 'Integrations Ltd',
  });
  await page.getByRole('heading', { name: 'Welcome, Ivy' }).waitFor();
  await openNav(page);
  await page.getByRole('link', { name: 'Integrations' }).click();
  await page.getByRole('button', { name: 'New API key' }).click();
  const dialog = page.getByRole('dialog', { name: 'New API key' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Shop');
  await dialog.getByLabel('Create, change and delete contacts').check();
  await dialog.getByRole('button', { name: 'Create key' }).click();
  const shown = page.getByRole('dialog', { name: 'Copy your API key' });
  const key = (await shown.locator('code').textContent())!.trim();
  expect(key).toMatch(/^mlr_[A-Za-z0-9]{8}_[A-Za-z0-9]{32}$/);
  await shown.getByRole('button', { name: 'I have copied it' }).click();

  // The key works without a session cookie (a fresh request context).
  const call = (method: 'get' | 'post', path: string, data?: unknown) =>
    page.context().request[method](path, {
      headers: { authorization: `Bearer ${key}`, cookie: '' },
      data,
    });
  const created = await call('post', '/api/v1/contacts', { email: 'api-made@example.org' });
  expect(created.status(), await created.text()).toBe(201);
  expect(created.headers()['ratelimit-limit']).toBe('120');
  await page.reload();
  await expect(page.getByText('POST /api/v1/contacts')).toBeVisible();

  await page.getByRole('button', { name: 'Revoke Shop' }).click();
  await page.getByRole('button', { name: 'Revoke now' }).click();
  await expect(page.getByText('Revoked')).toBeVisible();
  expect((await call('get', '/api/v1/contacts')).status()).toBe(401);
});

test('a webhook to a private address is refused when sent, never called', async ({ page }) => {
  await registerViaUi(page, {
    name: 'Wes Webhook',
    email: uniqueEmail('webhooks'),
    organisationName: 'Webhooks Ltd',
  });
  await page.getByRole('heading', { name: 'Welcome, Wes' }).waitFor();
  await openNav(page);
  await page.getByRole('link', { name: 'Integrations' }).click();
  await page.getByRole('button', { name: 'New webhook' }).click();
  const dialog = page.getByRole('dialog', { name: 'New webhook' });
  // Resolves to a loopback address: accepted as a URL, refused at send time.
  await dialog.getByRole('textbox', { name: 'Address' }).fill('https://localtest.me/hook');
  await dialog.getByRole('button', { name: 'Add webhook' }).click();
  const shown = page.getByRole('dialog', { name: 'Copy your signing secret' });
  await expect(shown.locator('code')).toHaveText(/^whsec_[0-9a-f]{64}$/);
  await shown.getByRole('button', { name: 'I have copied it' }).click();

  await page.getByRole('link', { name: 'https://localtest.me/hook' }).click();
  await page.getByRole('button', { name: 'Send test' }).click();
  await expect(page.getByText('A test event is on its way.')).toBeVisible();
  // The worker picks it up within a few seconds and refuses the address: it
  // resolves to loopback (or, with no DNS, cannot be found and is retried).
  await expect(page.getByRole('cell', { name: 'ping' })).toBeVisible();
  await expect(page.getByText(/points to a private network|could not be found/)).toBeVisible({
    timeout: 30_000,
  });
});
