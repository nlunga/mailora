import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { openNav, registerViaUi, uniqueEmail } from './helpers';

const CSV = [
  'Email,First name,Last name,Company',
  'ada@example.com,Ada,Lovelace,Analytical Engines',
  'grace@example.com,Grace,Hopper,Navy',
  'not-an-email,Bad,Row,Nowhere',
  'ada@example.com,Ada,Again,Duplicate',
].join('\n');

test('import contacts from CSV, download the problem rows, and export', async ({ page }) => {
  test.setTimeout(90_000);
  await registerViaUi(page, {
    name: 'Import Tester',
    email: uniqueEmail('imports'),
    organisationName: 'Imports Ltd',
  });
  const origin = new URL(page.url()).origin;
  const post = async (url: string, data: unknown) => {
    const res = await page.request.post(url, { data, headers: { origin } });
    expect(res.status(), await res.text()).toBe(201);
  };
  await post('/api/audiences', { name: 'Newsletter' });
  await post('/api/custom-fields', { label: 'Company', key: 'company', type: 'text' });

  await openNav(page);
  await page.getByRole('link', { name: 'Contacts' }).click();
  await page.getByRole('heading', { name: 'Contacts', exact: true }).waitFor();
  await page.getByRole('link', { name: 'Import' }).click();
  await page.getByRole('heading', { name: 'Import contacts' }).waitFor();
  await page.locator('input[type="file"]').setInputFiles({
    name: 'people.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(CSV),
  });

  // Mapping: suggested from the headers, previewed with the shared validator.
  await page.getByRole('heading', { name: 'Match columns' }).first().waitFor();
  await expect(page.getByLabel('Import “Email” as')).toHaveValue('email');
  await expect(page.getByLabel('Import “Company” as')).toHaveValue(/^field:/);
  await expect(page.getByText('Email address is not valid')).toBeVisible();
  await page.getByLabel('Add to audience').selectOption({ label: 'Newsletter' });
  await page.getByLabel('Status for people new to this audience').selectOption('subscribed');
  await page.getByRole('button', { name: 'Import 4 rows' }).click();
  await expect(page.getByText('Confirm you have permission to email these people')).toBeVisible();
  await page.getByLabel(/everyone in this file agreed/).check();
  await page.getByRole('button', { name: 'Import 4 rows' }).click();

  // The worker imports in the background; the page polls for progress.
  await expect(page.getByRole('heading', { name: 'Import finished' })).toBeVisible({
    timeout: 30_000,
  });
  const added = page.locator('dl div').filter({ hasText: 'Added' });
  await expect(added.locator('dd')).toHaveText('2');

  const reportDownload = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download 2 problem rows' }).click();
  const report = await readFile(await (await reportDownload).path());
  const lines = report
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trim()
    .split('\r\n');
  expect(lines).toEqual([
    'Row,Problem,Email,First name,Last name,Company',
    '4,Email address is not valid,not-an-email,Bad,Row,Nowhere',
    '5,Duplicate of an earlier row in this file,ada@example.com,Ada,Again,Duplicate',
  ]);

  await page.getByRole('link', { name: 'View contacts' }).click();
  await expect(page.getByRole('link', { name: 'Ada Lovelace' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Grace Hopper' })).toBeVisible();

  // Exports are built in the background (ADR-0025) and downloaded from Exports.
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByRole('link', { name: 'Exports', exact: true }).first().click();
  const list = page.getByRole('list', { name: 'Your exports' });
  await expect(list.getByText('Ready')).toBeVisible({ timeout: 20_000 });
  const exportDownload = page.waitForEvent('download');
  await list.getByRole('link', { name: /Download/ }).click();
  const exported = (await readFile(await (await exportDownload).path())).toString('utf8');
  expect(exported.split('\r\n')[0]).toBe(
    '\uFEFFemail,first_name,last_name,email_status,tags,created_at,company',
  );
  expect(exported).toContain('ada@example.com,Ada,Lovelace,active,,');
  expect(exported).toContain(',Analytical Engines');

  // History lists the import.
  await page.goto('/app/contacts/imports');
  await expect(page.getByRole('link', { name: /people\.csv/ })).toContainText('Completed');
});
