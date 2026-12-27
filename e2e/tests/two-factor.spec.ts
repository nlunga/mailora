import { expect, test } from '@playwright/test';
import { base32Decode, hotp, totpStep } from '../../apps/api/src/lib/totp';
import { PASSWORD, openNav, registerViaUi, uniqueEmail, waitForEmail } from './helpers';

/** Two-factor sign-in (slice 22b): set up, sign in with a code, then with a recovery code. */
test('turns on two-factor sign-in and signs in with a code and with a recovery code', async ({
  page,
  context,
}) => {
  test.setTimeout(60_000);
  const email = uniqueEmail('mfa');
  await registerViaUi(page, { name: 'Tove Factor', email, organisationName: 'Two Step Ltd' });
  await openNav(page);
  await page.getByRole('link', { name: 'Your account' }).click();

  const setupForm = page.locator('form').filter({ hasText: 'Set up two-factor sign-in' });
  await setupForm.getByLabel('Current password').fill(PASSWORD);
  await setupForm.getByRole('button', { name: 'Set up two-factor sign-in' }).click();
  const secret = (await page.getByTestId('mfa-secret').innerText()).replace(/\s/g, '');
  const code = (offset = 0) => hotp(base32Decode(secret), totpStep(Date.now()) + offset);

  await page.getByLabel('Code from the app').fill(code());
  await page.getByRole('button', { name: 'Turn on' }).click();
  const list = page.getByRole('list', { name: 'Recovery codes' });
  await expect(list.getByRole('listitem')).toHaveCount(10);
  const recovery = await list.getByRole('listitem').first().innerText();
  await page.getByRole('button', { name: 'I have saved them' }).click();
  await expect(page.getByText(/Two-factor sign-in is on/)).toBeVisible();
  await waitForEmail(email, /Two-factor sign-in is on/);

  // Signing in now needs the code. The setup used this step's code, so use the next.
  const signIn = async (answer: string) => {
    await context.clearCookies();
    await page.goto('/login');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByLabel('Authentication code').fill(answer);
    await page.getByRole('button', { name: 'Verify' }).click();
  };
  await signIn('000000');
  await expect(page.getByText('That code is not right.').first()).toBeVisible();
  await page.getByLabel('Authentication code').fill(code(1));
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByRole('heading', { name: 'Welcome, Tove' })).toBeVisible();

  // Lost phone: a recovery code works once, and the owner is told.
  await signIn(recovery);
  await expect(page.getByRole('heading', { name: 'Welcome, Tove' })).toBeVisible();
  await waitForEmail(email, /recovery code was used/);
  await signIn(recovery);
  await expect(page.getByText('That code is not right.').first()).toBeVisible();
});
