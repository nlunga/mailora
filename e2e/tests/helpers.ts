import { expect, type Page } from '@playwright/test';

let counter = 0;
export function uniqueEmail(prefix: string): string {
  counter += 1;
  return `${prefix}.${Date.now()}.${counter}@example.test`;
}

export const PASSWORD = 'a-long-enough-passphrase';

export async function registerViaUi(
  page: Page,
  input: { name: string; email: string; organisationName: string },
): Promise<void> {
  await page.goto('/register');
  await page.getByLabel('Your name').fill(input.name);
  await page.getByLabel('Work email').fill(input.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByLabel('Organisation name').fill(input.organisationName);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/app$/);
}

/** Open the main navigation on small screens; no-op on desktop. */
export async function openNav(page: Page): Promise<void> {
  const toggle = page.getByRole('button', { name: 'Open navigation' });
  if (await toggle.isVisible()) await toggle.click();
}

/** The organisation switcher currently on screen (sidebar or mobile drawer). */
export function orgSwitcher(page: Page) {
  return page.getByLabel('Organisation', { exact: true }).filter({ visible: true });
}
