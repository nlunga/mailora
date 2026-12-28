import { expect, test } from '@playwright/test';
import { openNav, registerViaUi, uniqueEmail } from './helpers';

test('manage audiences, fields, tags and a contact’s consent', async ({ page }) => {
  test.setTimeout(60_000);
  await registerViaUi(page, {
    name: 'Grace Hopper',
    email: uniqueEmail('contacts'),
    organisationName: 'Compilers Inc',
  });

  // Audience
  await openNav(page);
  await page.getByRole('link', { name: 'Audiences' }).click();
  await page.getByRole('heading', { name: 'Audiences', exact: true }).waitFor();
  await page.getByLabel('Name').fill('Newsletter');
  await page.getByRole('button', { name: 'Create audience' }).click();
  await expect(page.getByRole('link', { name: 'Newsletter' })).toBeVisible();

  // Custom field and tag
  await openNav(page);
  await page.getByRole('link', { name: 'Contacts' }).click();
  await page.getByRole('heading', { name: 'Contacts', exact: true }).waitFor();
  await page.getByRole('link', { name: 'Fields & tags' }).click();
  await page.getByRole('heading', { name: 'Fields & tags' }).waitFor();
  await page.getByLabel('Field name').fill('Company');
  await expect(page.getByLabel('Key')).toHaveValue('company');
  await page.getByRole('button', { name: 'Add field' }).click();
  await expect(page.getByText('{{contact.company}}')).toBeVisible();
  await page.getByLabel('New tag').fill('VIP');
  await page.getByRole('button', { name: 'Add tag' }).click();
  await expect(page.getByRole('link', { name: 'VIP' })).toBeVisible();

  // Contact, subscribed with attested consent
  await page.goto('/app/contacts/new');
  await page.getByRole('heading', { name: 'Add contact' }).waitFor();
  await page.getByLabel('Email').fill('ada@example.com');
  await page.getByLabel('First name').fill('Ada');
  await page.getByLabel('Last name').fill('Lovelace');
  await page.getByLabel('Company').fill('Analytical Engines');
  await page.getByLabel('VIP').check();
  await page.getByLabel('Newsletter').selectOption('subscribed');
  await page.getByRole('button', { name: 'Add contact' }).click();
  await expect(page.getByText('Confirm you have permission to email this person')).toBeVisible();
  await page.getByLabel(/gave permission to receive email/).check();
  await page.getByRole('button', { name: 'Add contact' }).click();

  await page.getByRole('heading', { name: 'Ada Lovelace' }).waitFor();
  await expect(page.getByLabel('Company')).toHaveValue('Analytical Engines');
  await expect(page.getByText('Subscribed to Newsletter')).toBeVisible();
  await expect(page.getByText(/consent confirmed by team member/)).toBeVisible();

  // Unsubscribing cannot be undone by hand: only re-confirmation is offered.
  await page.getByRole('button', { name: 'Unsubscribe' }).click();
  await expect(page.getByText('Unsubscribed from Newsletter')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Unsubscribe' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Ask to re-confirm' }).click();
  await expect(page.getByText('Added to Newsletter as pending')).toBeVisible();

  // Second contact, then search and a bulk action from the list.
  await page.goto('/app/contacts/new');
  await page.getByLabel('Email').fill('grace@navy.example');
  await page.getByRole('button', { name: 'Add contact' }).click();
  await page.getByRole('heading', { name: 'grace@navy.example' }).waitFor();

  await page.goto('/app/contacts');
  await expect(page.getByRole('link', { name: 'Ada Lovelace' })).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search' }).fill('navy');
  await expect(page.getByRole('link', { name: 'Ada Lovelace' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'grace@navy.example' })).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search' }).fill('');
  await expect(page.getByRole('link', { name: 'Ada Lovelace' })).toBeVisible();

  await page.getByLabel('Select all contacts shown').check();
  const bar = page.getByRole('region', { name: 'Bulk actions' });
  await expect(bar.getByText('2 selected')).toBeVisible();
  await bar.getByLabel('Tag').selectOption({ label: 'VIP' });
  await bar.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByText('1 contact updated, 1 unchanged')).toBeVisible();

  await page
    .getByLabel('Tag', { exact: true })
    .filter({ visible: true })
    .first()
    .selectOption({ label: 'VIP' });
  await expect(page.getByRole('link', { name: 'grace@navy.example' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Ada Lovelace' })).toBeVisible();
});
