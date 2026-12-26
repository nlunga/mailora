import { expect, test } from '@playwright/test';
import { linkPath, openNav, registerViaUi, uniqueEmail, waitForEmail } from './helpers';

// Organisations named "Free plan …" start on Free in the e2e database (the
// others get an unlimited plan so older specs are not limited).
test('an owner subscribes with the test payment page, gets an invoice, cancels and keeps the plan', async ({
  page,
}) => {
  const email = uniqueEmail('billing');
  await registerViaUi(page, {
    name: 'Bea Billing',
    email,
    organisationName: 'Free plan Billing Co',
  });
  await page.goto(linkPath(await waitForEmail(email, /Verify your email/), '/verify-email'));
  await expect(page.getByText('Your email address is verified.')).toBeVisible();
  await page.getByRole('link', { name: 'Continue to Mailora' }).click();
  await expect(page.getByRole('heading', { name: 'Welcome, Bea' })).toBeVisible();
  await openNav(page);
  await page.getByRole('link', { name: 'Billing' }).click();
  await expect(page.getByRole('heading', { name: 'Billing', exact: true })).toBeVisible();
  await expect(page.getByRole('progressbar', { name: 'Contacts' })).toBeVisible();

  await page.getByRole('button', { name: 'Choose Starter' }).click();
  await expect(page.getByRole('heading', { name: 'Test payment' })).toBeVisible();
  await page.getByRole('button', { name: 'Approve payment' }).click();
  await expect(page.getByText(/Payment received/)).toBeVisible();
  await expect(page.getByText('Your current plan')).toBeVisible();
  await expect(page.getByText(/renews on/)).toBeVisible();

  const receipt = await waitForEmail(email, /Payment received: MLR-\d{6}/);
  const number = /MLR-\d{6}/.exec(receipt.subject)![0];
  await page.getByRole('link', { name: number }).click();
  await expect(page.getByRole('heading', { name: new RegExp(number) })).toBeVisible();
  await expect(page.getByText('Mailora Starter plan')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Print or save as PDF' })).toBeVisible();

  await page.getByRole('link', { name: 'Back to billing' }).click();
  await page.getByRole('button', { name: 'Cancel plan' }).click();
  await page.getByRole('button', { name: 'Yes, cancel at period end' }).click();
  await expect(page.getByText(/plan is cancelled and ends on/)).toBeVisible();
  await page.getByRole('button', { name: 'Keep my plan' }).click();
  await expect(page.getByText(/plan is cancelled and ends on/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Cancel plan' })).toBeVisible();
});
