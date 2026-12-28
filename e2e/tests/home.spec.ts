import { expect, test } from '@playwright/test';
import { registerViaUi, uniqueEmail } from './helpers';

test('a visitor reads the home page, sees the plans and creates an account', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Email marketing your small team can run',
  );
  await page.getByRole('link', { name: 'See the plans' }).click();
  await expect(
    page.getByRole('heading', { name: 'Start free, pay when you grow' }),
  ).toBeInViewport();
  const width = page.viewportSize()!.width;
  expect(await page.evaluate<number>('document.documentElement.scrollWidth')).toBeLessThanOrEqual(
    width,
  );
  await page.getByText('Can I leave with my contacts?').click();
  await expect(page.getByText(/Export them as a CSV file/)).toBeVisible();
  await page.getByRole('link', { name: 'Start with Starter' }).click();
  await expect(page).toHaveURL(/\/register$/);

  await registerViaUi(page, {
    name: 'Home Visitor',
    email: uniqueEmail('home'),
    organisationName: 'Home Ltd',
  });
  await page.goto('/');
  await page.getByRole('link', { name: 'Open Mailora' }).first().click();
  await expect(page).toHaveURL(/\/app$/);
});
