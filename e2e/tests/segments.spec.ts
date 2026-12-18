import { expect, test } from '@playwright/test';
import { openNav, registerViaUi, uniqueEmail } from './helpers';

test('build a segment with a live preview, save it, and filter contacts by it', async ({
  page,
}) => {
  await registerViaUi(page, {
    name: 'Segment Tester',
    email: uniqueEmail('segments'),
    organisationName: 'Segments Ltd',
  });
  const origin = new URL(page.url()).origin;
  const post = async (url: string, data: unknown) => {
    const res = await page.request.post(url, { data, headers: { origin } });
    expect(res.status(), await res.text()).toBe(201);
    return ((await res.json()) as { id: string }).id;
  };
  const seats = await post('/api/custom-fields', { label: 'Seats', key: 'seats', type: 'number' });
  await post('/api/tags', { name: 'Trade show' });
  for (const [email, n] of [
    ['big@corp.example', 120],
    ['mid@corp.example', 40],
    ['small@shop.example', 3],
  ] as const) {
    await post('/api/contacts', { email, attributes: { [seats]: n } });
  }

  await openNav(page);
  await page.getByRole('link', { name: 'Segments' }).click();
  await page.getByRole('heading', { name: 'Segments', exact: true }).waitFor();
  await page.getByRole('link', { name: 'New segment' }).click();
  await page.getByLabel('Name').fill('Corporate accounts');
  await page.getByLabel('Group 1, condition 1: what to check').selectOption({ label: 'Seats' });
  await page.getByLabel('Group 1, condition 1: comparison').selectOption({ label: 'is at least' });
  await page.getByLabel('Group 1, condition 1: value').fill('10');
  await expect(page.getByText('contacts match')).toBeVisible();
  await expect(page.getByText('2', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Add condition' }).click();
  await page.getByLabel('Group 1, condition 2: comparison').selectOption({ label: 'ends with' });
  await page.getByLabel('Group 1, condition 2: value').fill('@corp.example');
  await page.getByRole('button', { name: 'Save segment' }).click();
  await expect(page.getByText('Segment saved.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Corporate accounts' })).toBeVisible();

  await page.getByRole('link', { name: 'View contacts' }).click();
  await expect(page.getByRole('link', { name: 'big@corp.example' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'mid@corp.example' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'small@shop.example' })).toHaveCount(0);
  await expect(page.getByLabel('Segment')).toHaveValue(/[0-9a-f-]{36}/);

  await page.goto('/app/segments');
  await page.getByRole('button', { name: 'Count contacts in Corporate accounts' }).click();
  await expect(page.getByText(/2\s+contacts/)).toBeVisible();
});
