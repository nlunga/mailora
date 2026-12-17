import { test } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerViaUi, uniqueEmail } from './helpers';

/**
 * Captures real application screenshots for the documentation.
 * Run with: npm run e2e:screenshots
 */
const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../docs/screenshots');

test('capture documentation screenshots', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/login');
  await page.getByRole('heading', { name: 'Sign in to Mailora' }).waitFor();
  await page.screenshot({ path: `${OUT}/auth/login.png` });
  await page.goto('/register');
  await page.getByRole('heading', { name: 'Create your Mailora account' }).waitFor();
  await page.screenshot({ path: `${OUT}/auth/register.png` });

  await registerViaUi(page, {
    name: 'Ada Lovelace',
    email: uniqueEmail('screens'),
    organisationName: 'Analytical Engines',
  });
  await page.getByRole('heading', { name: 'Welcome, Ada' }).waitFor();
  await page.screenshot({ path: `${OUT}/shell/overview-desktop.png` });
  await page.goto('/app/settings/team');
  await page.getByRole('table', { name: 'Team members' }).waitFor();
  await page.screenshot({ path: `${OUT}/organisations/team-desktop.png` });
  await page.goto('/app/organisations/new');
  await page.getByRole('heading', { name: 'New organisation' }).waitFor();
  await page.screenshot({ path: `${OUT}/organisations/new-organisation.png` });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/app');
  await page.getByRole('heading', { name: 'Welcome, Ada' }).waitFor();
  await page.screenshot({ path: `${OUT}/shell/overview-mobile.png` });
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await page.screenshot({ path: `${OUT}/shell/navigation-mobile.png` });
});
