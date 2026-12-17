import { expect, test } from '@playwright/test';
import { PASSWORD, openNav, orgSwitcher, registerViaUi, uniqueEmail } from './helpers';

test('register, manage organisations, sign out and back in', async ({ page }) => {
  const email = uniqueEmail('journey');
  await registerViaUi(page, { name: 'Grace Hopper', email, organisationName: 'Compiler Co' });

  await expect(page.getByRole('heading', { name: 'Welcome, Grace' })).toBeVisible();
  await expect(page.getByText("You're working in Compiler Co.")).toBeVisible();

  // Team page lists the owner.
  await openNav(page);
  await page.getByRole('link', { name: 'Team' }).click();
  await expect(page.getByRole('heading', { name: 'Team', exact: true })).toBeVisible();
  const table = page.getByRole('table', { name: 'Team members' });
  await expect(table.getByText(email)).toBeVisible();
  await expect(table.getByText('Organisation Owner')).toBeVisible();

  // Create a second organisation; it becomes active.
  await openNav(page);
  await orgSwitcher(page).selectOption({ label: '+ New organisation…' });
  await expect(page.getByRole('heading', { name: 'New organisation' })).toBeVisible();
  await page.getByLabel('Organisation name').fill('Navy Labs');
  await page.getByRole('button', { name: 'Create organisation' }).click();
  await expect(page.getByText("You're working in Navy Labs.")).toBeVisible();

  // Switch back.
  await openNav(page);
  await orgSwitcher(page).selectOption({ label: 'Compiler Co' });
  await expect(page.getByText("You're working in Compiler Co.")).toBeVisible();

  // Sign out; protected pages now redirect to sign-in.
  await openNav(page);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto('/app/settings/team');
  await expect(page).toHaveURL(/\/login\?next=%2Fapp%2Fsettings%2Fteam$/);

  // Wrong password is rejected with a clear message.
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('not-the-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('Email or password is incorrect.');

  // Correct password returns to the originally requested page.
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/app\/settings\/team$/);
  await expect(page.getByRole('heading', { name: 'Team', exact: true })).toBeVisible();
});

test('registration shows field errors and rejects duplicate emails', async ({ page }) => {
  await page.goto('/register');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByText('Enter your name')).toBeVisible();
  await expect(page.getByLabel('Work email')).toHaveAttribute('aria-invalid', 'true');

  const email = uniqueEmail('dupe');
  await registerViaUi(page, { name: 'First', email, organisationName: 'First Org' });
  await openNav(page);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);

  await page.goto('/register');
  await page.getByLabel('Your name').fill('Second');
  await page.getByLabel('Work email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByLabel('Organisation name').fill('Second Org');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByText('An account with this email already exists.')).toBeVisible();
});

test('mobile navigation drawer opens, closes and restores focus', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'drawer only exists on small screens');
  await registerViaUi(page, {
    name: 'Mobile User',
    email: uniqueEmail('drawer'),
    organisationName: 'Pocket Org',
  });
  const toggle = page.getByRole('button', { name: 'Open navigation' });
  await toggle.click();
  const drawer = page.getByRole('dialog', { name: 'Navigation' });
  await expect(drawer).toBeVisible();
  await drawer.getByRole('button', { name: 'Close navigation' }).click();
  await expect(drawer).toBeHidden();
  await expect(toggle).toBeFocused();

  await toggle.click();
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();

  await toggle.click();
  await drawer.getByRole('link', { name: 'Team' }).click();
  await expect(drawer).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Team', exact: true })).toBeVisible();
});
