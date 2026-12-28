import { expect, test } from '@playwright/test';
import { registerViaUi, uniqueEmail } from './helpers';

test('someone signed in opens the help pages, reads one and returns to the app', async ({
  page,
  isMobile,
}) => {
  await page.goto('/register');
  await registerViaUi(page, {
    name: 'Help Reader',
    email: uniqueEmail('help'),
    organisationName: 'Help Ltd',
  });
  if (isMobile) await page.getByRole('button', { name: 'Open navigation' }).click();
  const opened = page.waitForEvent('popup');
  await page.getByRole('link', { name: /Help and guides/ }).click();
  const help = await opened;
  await expect(help.getByRole('heading', { level: 1 })).toContainText('Help and guides');
  await help.getByRole('link', { name: 'Send your first campaign' }).click();
  await expect(help).toHaveURL(/\/docs\/tutorials\/first-campaign$/);
  await expect(help.getByRole('heading', { level: 1 })).toBeVisible();

  if (isMobile) await help.getByRole('button', { name: 'Menu', exact: true }).click();
  await help.getByRole('link', { name: 'Open Mailora' }).locator('visible=true').click();
  await expect(help).toHaveURL(/\/app$/);
});
