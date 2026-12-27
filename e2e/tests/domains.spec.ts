import { expect, test } from '@playwright/test';
import { openNav, registerViaUi, uniqueEmail } from './helpers';

test('add a sending domain, see its DNS records and check result, then remove it', async ({
  page,
}) => {
  await registerViaUi(page, {
    name: 'Domain Tester',
    email: uniqueEmail('domains'),
    organisationName: 'Domains Ltd',
  });
  // .example never resolves (RFC 2606): the real worker looks it up and finds nothing.
  const domain = `e2e-${Date.now().toString(36)}.example`;

  await openNav(page);
  await page.getByRole('link', { name: 'Deliverability' }).click();
  await page.getByRole('heading', { name: 'Deliverability', exact: true }).waitFor();
  // E2E runs under the development-only `warn` policy: sending still works,
  // so the warning says so rather than "cannot be sent".
  await expect(page.getByText(/No sending domain is verified/)).toBeVisible();
  await expect(page.getByText(/cannot be sent/)).toHaveCount(0);

  await page.getByLabel('Domain').fill('https://not-a-domain');
  await page.getByRole('button', { name: 'Add domain' }).click();
  await expect(page.getByText(/without http/)).toBeVisible();

  await page.getByLabel('Domain').fill(domain.toUpperCase());
  await page.getByRole('button', { name: 'Add domain' }).click();
  await page.getByRole('heading', { name: domain }).waitFor();
  // The record values, not the alert that names the same host once the check fails.
  const values = page.locator('dd');
  await expect(
    values.filter({
      hasText: new RegExp(`^mailora-[0-9a-f]{8}\\._domainkey\\.${domain.replace('.', '\\.')}$`),
    }),
  ).toBeVisible();
  await expect(values.filter({ hasText: /^v=DKIM1; k=rsa; p=/ })).toBeVisible();

  // The worker's check completes and the page refreshes by itself. With no
  // network the lookup fails instead: either way the domain is not verified.
  await expect(page.getByText(/^(DKIM record not found|Could not check)$/).first()).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByText(/Last checked/)).toBeVisible();

  await page.getByRole('button', { name: 'Check now' }).click();
  await expect(page.getByText(/Last checked/)).toBeVisible({ timeout: 20_000 });

  await page.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('button', { name: 'Remove domain?' }).click();
  await page.getByRole('heading', { name: 'Deliverability', exact: true }).waitFor();
  await expect(page.getByRole('link', { name: domain })).toHaveCount(0);
});
