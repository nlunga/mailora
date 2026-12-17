import { expect, test } from '@playwright/test';
import { PASSWORD, linkPath, openNav, registerViaUi, uniqueEmail, waitForEmail } from './helpers';

test('verifies the email address from the emailed link', async ({ page }) => {
  const email = uniqueEmail('verify');
  await registerViaUi(page, { name: 'Vera Verify', email, organisationName: 'Verify Co' });
  await expect(page.getByText('Confirm your email address.')).toBeVisible();

  const message = await waitForEmail(email, /Verify your email/);
  await page.goto(linkPath(message, '/verify-email'));
  await expect(page.getByText('Your email address is verified.')).toBeVisible();
  // The one-time token is removed from the address bar.
  expect(new URL(page.url()).search).toBe('');

  await page.getByRole('link', { name: 'Continue to Mailora' }).click();
  await expect(page.getByRole('heading', { name: 'Welcome, Vera' })).toBeVisible();
  await expect(page.getByText('Confirm your email address.')).toBeHidden();
});

test('resets a forgotten password and signs in with the new one', async ({ page, context }) => {
  const email = uniqueEmail('reset');
  await registerViaUi(page, { name: 'Rita Reset', email, organisationName: 'Reset Co' });
  await context.clearCookies();

  await page.goto('/login');
  await page.getByRole('link', { name: 'Forgot password?' }).click();
  await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible();
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByText(/a reset link is on its way/)).toBeVisible();

  const message = await waitForEmail(email, /Reset your Mailora password/);
  await page.goto(linkPath(message, '/reset-password'));
  const newPassword = 'a-brand-new-passphrase';
  await page.getByLabel('New password', { exact: true }).fill(newPassword);
  await page.getByLabel('Confirm new password').fill(newPassword);
  await page.getByRole('button', { name: 'Change password' }).click();
  await expect(page.getByText(/signed out on every device/)).toBeVisible();

  await page.getByRole('link', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in to Mailora' })).toBeVisible();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByLabel('Password').fill(newPassword);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Welcome, Rita' })).toBeVisible();
});

test('invites a teammate who joins with the assigned role', async ({ page, browser }) => {
  const ownerEmail = uniqueEmail('owner');
  const inviteeEmail = uniqueEmail('invitee');
  await registerViaUi(page, {
    name: 'Iris Owner',
    email: ownerEmail,
    organisationName: 'Invite Co',
  });
  // Only verified accounts may send invitations.
  await page.goto(linkPath(await waitForEmail(ownerEmail, /Verify your email/), '/verify-email'));
  await expect(page.getByText('Your email address is verified.')).toBeVisible();
  await page.getByRole('link', { name: 'Continue to Mailora' }).click();
  await expect(page.getByRole('heading', { name: 'Welcome, Iris' })).toBeVisible();

  await openNav(page);
  await page.getByRole('link', { name: 'Team' }).click();
  await page.getByLabel('Email address').fill(inviteeEmail);
  await page.getByLabel('Role').selectOption({ label: 'Designer' });
  await page.getByRole('button', { name: 'Send invitation', exact: true }).click();
  await expect(page.getByText(`Invitation sent to ${inviteeEmail}.`)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Pending invitations' })).toBeVisible();

  // The invitee opens the link in a separate, signed-out browser context.
  const message = await waitForEmail(inviteeEmail, /invited you to Invite Co/);
  const inviteeContext = await browser.newContext();
  const invitee = await inviteeContext.newPage();
  await invitee.goto(linkPath(message, '/invite'));
  await expect(invitee.getByRole('heading', { name: 'Join Invite Co' })).toBeVisible();
  await invitee.getByLabel('Your name').fill('Dana Designer');
  await invitee.getByLabel('Password').fill(PASSWORD);
  await invitee.getByRole('button', { name: 'Create account and join' }).click();
  await expect(invitee.getByText("You're working in Invite Co.")).toBeVisible();
  await inviteeContext.close();

  // The owner sees the new member with the assigned role.
  await page.reload();
  const table = page.getByRole('table', { name: 'Team members' });
  await expect(table.getByText(inviteeEmail)).toBeVisible();
  await expect(table.getByLabel('Role for Dana Designer')).toHaveValue('designer');
  await expect(page.getByRole('heading', { name: 'Pending invitations' })).toBeHidden();
});
