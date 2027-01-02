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
  // By width, not by looking for the button: before the page has rendered it is
  // not there yet, and the menu would silently stay closed (AUD-613).
  if (page.viewportSize()!.width >= 1024) return;
  await page.getByRole('button', { name: 'Open navigation' }).click();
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

/**
 * A full page with the app's sticky sidebar intact: the window is made as
 * tall as the page (Playwright's fullPage capture would cut the sidebar at
 * the window's height), then put back.
 */
export async function capturePage(page: Page, file: string): Promise<void> {
  const size = page.viewportSize()!;
  const height = await page.evaluate<number>('document.documentElement.scrollHeight');
  await page.setViewportSize({ width: size.width, height: Math.max(size.height, height) });
  await page.waitForTimeout(200);
  await page.screenshot({ path: file });
  await page.setViewportSize(size);
}

/** Sign up and confirm the address, so no reminder banner sits on the screens. */
export async function signUp(page: Page, prefix: string, organisationName = 'Analytical Engines') {
  const email = uniqueEmail(prefix);
  await registerViaUi(page, { name: 'Ada Lovelace', email, organisationName });
  await page.goto(linkPath(await waitForEmail(email, /Verify your email/), '/verify-email'));
  await page.getByText('Your email address is verified.').waitFor();
  await page.goto('/app');
  await page.getByRole('heading', { name: 'Welcome, Ada' }).waitFor();
  return email;
}
