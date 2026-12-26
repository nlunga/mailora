import { test } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { base32Decode, hotp, newTotpSecret, totpStep } from '../../apps/api/src/lib/totp';
import { registerViaUi, uniqueEmail } from './helpers';

/**
 * Screenshots of the platform admin portal (ADR-0017) for the documentation.
 * Run with: npm run e2e:screenshots
 */
const OUT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../docs/screenshots/admin',
);

test('capture admin portal screenshots', async ({ page, browser }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  const customer = await (await browser.newContext()).newPage();
  const orgName = `Free plan Harbour Bakery ${Date.now() % 10_000}`;
  await registerViaUi(customer, {
    name: 'Hana Baker',
    email: uniqueEmail('bakery'),
    organisationName: orgName,
  });

  const email = uniqueEmail('ops');
  await registerViaUi(page, { name: 'Olu Ops', email, organisationName: 'Mailora Operations' });
  const client = new pg.Client({ connectionString: process.env.E2E_DATABASE_MIGRATION_URL });
  await client.connect();
  const { rows } = await client.query<{ id: string }>(
    'update users set email_verified_at = now() where email = $1 returning id',
    [email],
  );
  const secret = newTotpSecret();
  await client.query('insert into platform_admins (user_id, totp_secret) values ($1, $2)', [
    rows[0]!.id,
    base32Decode(secret),
  ]);
  await client.end();

  await page.goto('/admin');
  await page.getByLabel('Authenticator code').waitFor();
  await page.screenshot({ path: `${OUT}/code.png` });
  await page
    .getByLabel('Authenticator code')
    .fill(hotp(base32Decode(secret), totpStep(Date.now())));
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('heading', { name: 'Overview' }).waitFor();
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: `${OUT}/overview.png`, fullPage: true });

  await page.getByRole('link', { name: 'Monitoring' }).click();
  await page.getByRole('heading', { name: 'Job queues' }).waitFor();
  await page.screenshot({ path: `${OUT}/monitoring.png`, fullPage: true });

  await page.getByRole('link', { name: 'Organisations' }).click();
  await page.getByLabel('Search').fill(orgName);
  await page.getByRole('link', { name: orgName }).click();
  await page.getByRole('heading', { name: orgName }).waitFor();
  await page.screenshot({ path: `${OUT}/organisation.png`, fullPage: true });
  await page.getByRole('button', { name: 'Suspend' }).click();
  await page.getByRole('dialog').getByLabel('Reason').fill('Reported for spam; under review');
  await page.screenshot({ path: `${OUT}/suspend-dialog.png` });
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('link', { name: 'Plans' }).click();
  await page.getByRole('button', { name: 'Save Starter' }).waitFor();
  await page.screenshot({ path: `${OUT}/plans.png` });
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByLabel('Maintenance mode is on').waitFor();
  await page.screenshot({ path: `${OUT}/settings.png`, fullPage: true });
  await page.getByRole('link', { name: 'Audit log' }).click();
  await page.getByText('Opened the admin portal').first().waitFor();
  await page.screenshot({ path: `${OUT}/audit.png` });

  await page.setViewportSize({ width: 412, height: 915 });
  await page.getByRole('link', { name: 'Monitoring' }).click();
  await page.getByRole('heading', { name: 'Job queues' }).waitFor();
  await page.screenshot({ path: `${OUT}/monitoring-mobile.png`, fullPage: true });
});
