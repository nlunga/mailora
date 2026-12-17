import { test } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PASSWORD, linkPath, registerViaUi, uniqueEmail, waitForEmail } from './helpers';

/**
 * Captures real application screenshots for the documentation.
 * Run with: npm run e2e:screenshots
 */
const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../docs/screenshots');

test('capture documentation screenshots', async ({ page, browser }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/login');
  await page.getByRole('heading', { name: 'Sign in to Mailora' }).waitFor();
  await page.screenshot({ path: `${OUT}/auth/login.png` });
  await page.goto('/register');
  await page.getByRole('heading', { name: 'Create your Mailora account' }).waitFor();
  await page.screenshot({ path: `${OUT}/auth/register.png` });

  await page.goto('/forgot-password');
  await page.getByRole('heading', { name: 'Reset your password' }).waitFor();
  await page.screenshot({ path: `${OUT}/auth/forgot-password.png` });

  const ownerEmail = uniqueEmail('screens');
  await registerViaUi(page, {
    name: 'Ada Lovelace',
    email: ownerEmail,
    organisationName: 'Analytical Engines',
  });
  await page.getByRole('heading', { name: 'Welcome, Ada' }).waitFor();
  await page.getByText('Confirm your email address.').waitFor();
  await page.screenshot({ path: `${OUT}/shell/overview-unverified.png` });

  await page.goto(linkPath(await waitForEmail(ownerEmail, /Verify your email/), '/verify-email'));
  await page.getByText('Your email address is verified.').waitFor();
  await page.screenshot({ path: `${OUT}/auth/email-verified.png` });

  await page.goto('/app');
  await page.getByRole('heading', { name: 'Welcome, Ada' }).waitFor();
  await page.screenshot({ path: `${OUT}/shell/overview-desktop.png` });

  // Team management with a joined member and a pending invitation.
  const memberEmail = uniqueEmail('charles');
  await page.goto('/app/settings/team');
  await page.getByLabel('Email address').fill(memberEmail);
  await page.getByLabel('Role').selectOption({ label: 'Campaign Manager' });
  await page.getByRole('button', { name: 'Send invitation', exact: true }).click();
  await page.getByText(`Invitation sent to ${memberEmail}.`).waitFor();
  const invitation = await waitForEmail(memberEmail, /invited you/);

  const guest = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const guestPage = await guest.newPage();
  await guestPage.goto(linkPath(invitation, '/invite'));
  await guestPage.getByRole('heading', { name: 'Join Analytical Engines' }).waitFor();
  await guestPage.screenshot({ path: `${OUT}/organisations/accept-invitation.png` });
  await guestPage.getByLabel('Your name').fill('Charles Babbage');
  await guestPage.getByLabel('Password').fill(PASSWORD);
  await guestPage.getByRole('button', { name: 'Create account and join' }).click();
  await guestPage.getByText("You're working in Analytical Engines.").waitFor();
  await guest.close();

  await page.getByLabel('Email address').fill(uniqueEmail('mary'));
  await page.getByLabel('Role').selectOption({ label: 'Designer' });
  await page.getByRole('button', { name: 'Send invitation', exact: true }).click();
  await page.getByRole('heading', { name: 'Pending invitations' }).waitFor();
  await page.reload();
  await page.getByLabel('Role for Charles Babbage').waitFor();
  await page.screenshot({ path: `${OUT}/organisations/team-desktop.png`, fullPage: true });
  await page.goto('/app/organisations/new');
  await page.getByRole('heading', { name: 'New organisation' }).waitFor();
  await page.screenshot({ path: `${OUT}/organisations/new-organisation.png` });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/app');
  await page.getByRole('heading', { name: 'Welcome, Ada' }).waitFor();
  await page.screenshot({ path: `${OUT}/shell/overview-mobile.png` });
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await page.screenshot({ path: `${OUT}/shell/navigation-mobile.png` });
  await page.getByRole('button', { name: 'Close navigation' }).click();
  await page.goto('/app/settings/team');
  await page.getByRole('table', { name: 'Team members' }).waitFor();
  await page.screenshot({ path: `${OUT}/organisations/team-mobile.png`, fullPage: true });
});
