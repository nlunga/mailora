import { expect, test } from '@playwright/test';
import { PASSWORD, linkPath, openNav, registerViaUi, uniqueEmail, waitForEmail } from './helpers';

/** Account settings and organisation rename (slice 22a, AUD-362). */
test('renames the organisation, changes name, password and email, and signs in with them', async ({
  page,
  context,
}) => {
  test.setTimeout(60_000);
  const email = uniqueEmail('account');
  await registerViaUi(page, { name: 'Alma Account', email, organisationName: 'Old Name Ltd' });

  // The organisation's name.
  await openNav(page);
  await page.getByRole('link', { name: 'Organisation', exact: true }).click();
  await page.getByLabel('Organisation name').fill('New Name Ltd');
  await page.getByRole('button', { name: 'Rename organisation' }).click();
  await expect(page.getByText('The organisation is renamed.')).toBeVisible();
  await expect(page.getByText('Settings for New Name Ltd.')).toBeVisible();

  // Your own name.
  await openNav(page);
  await page.getByRole('link', { name: 'Your account' }).click();
  await page.getByLabel('Your name').fill('Alma King');
  await page.getByRole('button', { name: 'Save name' }).click();
  await expect(page.getByText('Your name is saved.')).toBeVisible();

  // The password.
  const newPassword = 'a-different-passphrase';
  const passwordForm = page.locator('form').filter({ hasText: 'Change password' });
  await passwordForm.getByLabel('Current password').fill(PASSWORD);
  await passwordForm.getByLabel('New password', { exact: true }).fill(newPassword);
  await passwordForm.getByLabel('Confirm new password').fill(newPassword);
  await passwordForm.getByRole('button', { name: 'Change password' }).click();
  await expect(page.getByText(/your other sessions are signed out/)).toBeVisible();
  await waitForEmail(email, /password was changed/);

  // The email address: nothing changes until the new inbox confirms it.
  const next = uniqueEmail('moved');
  const emailForm = page.locator('form').filter({ hasText: 'Send confirmation link' });
  await emailForm.getByLabel('New email address').fill(next);
  await emailForm.getByLabel('Current password').fill(newPassword);
  await emailForm.getByRole('button', { name: 'Send confirmation link' }).click();
  await expect(page.getByText(/Waiting for you to confirm/)).toBeVisible();
  const link = linkPath(await waitForEmail(next, /Confirm your new email/), '/confirm-email');
  // The current address is warned at once, while the change can still be stopped.
  await waitForEmail(email, /asked to change your Mailora email/);

  await context.clearCookies();
  await page.goto(link);
  // Opening the link changes nothing until the person confirms.
  await page.getByRole('button', { name: 'Confirm new address' }).click();
  await expect(page.getByText(/Your email address is now/)).toBeVisible();
  expect(new URL(page.url()).search).toBe('');
  await waitForEmail(email, /email address was changed/);

  await page.getByRole('link', { name: 'Sign in' }).click();
  await page.getByLabel('Email').fill(next);
  await page.getByLabel('Password').fill(newPassword);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Welcome, Alma' })).toBeVisible();
  await openNav(page);
  await expect(
    page.getByRole('link', { name: 'Your account' }).filter({ visible: true }),
  ).toHaveAttribute('title', next);
});
