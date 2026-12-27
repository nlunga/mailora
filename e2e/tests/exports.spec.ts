import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { openNav, registerViaUi, uniqueEmail } from './helpers';

/** Background exports (slice B): asked for in the API, built by the worker, downloaded. */
test('export contacts in the background and download the file', async ({ page }) => {
  test.setTimeout(60_000);
  await registerViaUi(page, {
    name: 'Ada Export',
    email: uniqueEmail('exports'),
    organisationName: 'Exports Ltd',
  });
  await page.goto('/app/contacts/new');
  await page.getByRole('heading', { name: 'Add contact' }).waitFor();
  await page.getByLabel('Email').fill('reader@example.com');
  await page.getByLabel('First name').fill('Reader');
  await page.getByRole('button', { name: /^(Add|Save|Create) contact$/ }).click();
  await page.waitForURL(/\/app\/contacts\/[0-9a-f-]{36}$/);

  await openNav(page);
  await page.getByRole('link', { name: 'Contacts', exact: true }).click();
  await page.getByRole('heading', { name: 'Contacts', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(page.getByText(/Your export is being built/)).toBeVisible();
  await page.getByRole('link', { name: 'Exports', exact: true }).first().click();
  await page.getByRole('heading', { name: 'Exports', exact: true }).waitFor();

  // The worker polls every second; the page refreshes while it builds.
  const list = page.getByRole('list', { name: 'Your exports' });
  await expect(list.getByText('Ready')).toBeVisible({ timeout: 20_000 });
  await expect(list.getByText(/1 row,/)).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    list.getByRole('link', { name: /Download/ }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^contacts-\d{4}-\d{2}-\d{2}\.csv$/);
  const body = await readFile((await download.path())!, 'utf8');
  expect(body).toContain('reader@example.com');
});
