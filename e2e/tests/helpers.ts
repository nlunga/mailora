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

const SINK = 'http://127.0.0.1:8126';

export interface SunkEmail {
  subject: string;
  text: string;
  html: string;
  listUnsubscribe: string | null;
  listUnsubscribePost: string | null;
}

/** Wait for an email to `to` (optionally matching `subject`) to reach the SMTP sink. */
export async function waitForEmail(
  to: string,
  subject?: RegExp,
  timeoutMs = 20_000,
): Promise<SunkEmail> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fetch(`${SINK}/messages?to=${encodeURIComponent(to)}`);
    const list = (await res.json()) as SunkEmail[];
    const match = list.reverse().find((m) => !subject || subject.test(m.subject));
    if (match) return match;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(
    `No email to ${to}${subject ? ` matching ${subject}` : ''} within ${timeoutMs} ms`,
  );
}

/** The path and query of the first link to `path` in an email, for page.goto(). */
export function linkPath(email: { text: string }, path: string): string {
  const match = email.text.match(new RegExp(`https?://[^\\s/]+(${path}\\?token=[A-Za-z0-9_%-]+)`));
  if (!match?.[1]) throw new Error(`No ${path} link in email`);
  return match[1];
}
