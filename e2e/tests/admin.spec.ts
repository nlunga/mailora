import { expect, test } from '@playwright/test';
import pg from 'pg';
import { base32Decode, hotp, newTotpSecret, totpStep } from '../../apps/api/src/lib/totp';
import { registerViaUi, uniqueEmail } from './helpers';

/** Grant the role the way the admin CLI does (the e2e API uses the development key). */
async function grantAdmin(email: string): Promise<string> {
  const client = new pg.Client({ connectionString: process.env.E2E_DATABASE_MIGRATION_URL });
  await client.connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      'update users set email_verified_at = now() where email = $1 returning id',
      [email],
    );
    const userId = rows[0]!.id;
    const secret = newTotpSecret();
    await client.query('insert into platform_admins (user_id, totp_secret) values ($1, $2)', [
      userId,
      base32Decode(secret),
    ]);
    return secret;
  } finally {
    await client.end();
  }
}

test('a platform administrator opens the portal with a code and suspends an organisation', async ({
  page,
  browser,
}) => {
  // A customer, in their own browser.
  const orgName = `Free plan Suspended ${Date.now()}`;
  const customerContext = await browser.newContext();
  const customer = await customerContext.newPage();
  await registerViaUi(customer, {
    name: 'Cara Customer',
    email: uniqueEmail('customer'),
    organisationName: orgName,
  });

  const email = uniqueEmail('root');
  await registerViaUi(page, { name: 'Ada Admin', email, organisationName: 'Operator Co' });
  const secret = await grantAdmin(email);

  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: 'Platform administration' })).toBeVisible();
  await page
    .getByLabel('Authenticator code')
    .fill(hotp(base32Decode(secret), totpStep(Date.now())));
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await expect(page.getByText(/recorded in the audit log/)).toBeVisible();

  await page.getByRole('link', { name: 'Monitoring' }).click();
  await expect(page.getByRole('heading', { name: 'Monitoring' })).toBeVisible();
  await expect(page.getByRole('meter', { name: 'Memory in use' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Job queues' })).toBeVisible();

  await page.getByRole('link', { name: 'Organisations' }).click();
  await page.getByLabel('Search').fill(orgName);
  await page.getByRole('link', { name: orgName }).click();
  await expect(page.getByRole('heading', { name: orgName })).toBeVisible();
  await expect(page.getByText('Free plan (no subscription).')).toBeVisible();

  await page.getByRole('button', { name: 'Suspend' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Reason').fill('Reported for spam');
  await dialog.getByRole('button', { name: 'Suspend' }).click();
  await expect(page.getByText('suspended', { exact: true })).toBeVisible();

  // The customer is shut out; nothing is deleted.
  await customer.reload();
  await expect(customer.getByText(`${orgName} is suspended.`)).toBeVisible();

  await page.getByRole('link', { name: /audit log/ }).click();
  await expect(page.getByText('Suspended an organisation')).toBeVisible();
  await expect(page.getByText('“Reported for spam”')).toBeVisible();

  // Reactivate, and leave the portal.
  await page.goBack();
  await page.getByRole('button', { name: 'Reactivate' }).click();
  await page.getByRole('dialog').getByLabel('Reason').fill('Cleared after review');
  await page.getByRole('dialog').getByRole('button', { name: 'Reactivate' }).click();
  await expect(page.getByRole('button', { name: 'Suspend' })).toBeVisible();
  await page.getByRole('button', { name: 'Leave admin' }).click();
  await expect(page).toHaveURL(/\/app$/);
  await customerContext.close();
});

test('the portal is not there for customers', async ({ page }) => {
  await registerViaUi(page, {
    name: 'Nia Nobody',
    email: uniqueEmail('nobody'),
    organisationName: 'Nobody Co',
  });
  await page.goto('/admin');
  await expect(page.getByText('Page not found')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Platform admin' })).toHaveCount(0);
});
