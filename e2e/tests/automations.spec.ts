import { expect, test } from '@playwright/test';
import { openNav, registerViaUi, uniqueEmail, waitForEmail } from './helpers';

test('build, publish and run a welcome automation', async ({ page }) => {
  await registerViaUi(page, {
    name: 'Ada Automator',
    email: uniqueEmail('automations'),
    organisationName: 'Flows Ltd',
  });
  await page.getByRole('heading', { name: 'Welcome, Ada' }).waitFor();
  const origin = new URL(page.url()).origin;
  const post = async (url: string, data: unknown) => {
    const res = await page.request.post(url, { data, headers: { origin } });
    expect(res.status(), await res.text()).toBe(201);
    return ((await res.json()) as { id: string }).id;
  };
  const audience = await post('/api/audiences', { name: 'Newsletter' });
  await post('/api/tags', { name: 'Welcomed' });

  // Create it: an audience and a trigger.
  await openNav(page);
  await page.getByRole('link', { name: 'Automations', exact: true }).click();
  await page.getByRole('button', { name: 'New automation' }).click();
  const dialog = page.getByRole('dialog', { name: 'New automation' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Welcome');
  await expect(dialog.getByRole('combobox', { name: 'Audience' })).toHaveValue(audience);
  await dialog.getByRole('button', { name: 'Create automation' }).click();
  const workflow = page.getByLabel('Workflow', { exact: true });
  await expect(workflow.getByText('When someone subscribes to the audience')).toBeVisible();
  await expect(page.getByText('Add at least one step.')).toBeVisible();

  // A "Send email" step: its email is created and the workflow saved at once.
  await page.getByRole('button', { name: 'Add a step at the start' }).click();
  await page.getByRole('menuitem', { name: 'Send email' }).click();
  await expect(page.getByRole('heading', { name: 'Send email' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Subject' }).fill('Welcome {{contact.first_name|there}}');
  await page.getByRole('textbox', { name: 'Sender name' }).fill('Flows');
  await page.getByRole('textbox', { name: 'Sender email' }).fill('hello@flows.example');
  await page.getByRole('button', { name: 'Save email settings' }).click();
  await expect(page.getByRole('button', { name: 'Save email settings' })).toBeDisabled();

  // The starter email's button needs a link (as a designer would add).
  const id = page.url().split('/').pop()!;
  const automation = (await (await page.request.get(`/api/automations/${id}`)).json()) as {
    emails: Array<{ designId: string }>;
  };
  const designId = automation.emails[0]!.designId;
  const design = (await (await page.request.get(`/api/designs/${designId}`)).json()) as {
    revision: number;
    document: {
      rows: Array<{ columns: Array<{ blocks: Array<{ type: string; href?: string }> }> }>;
    };
  };
  for (const row of design.document.rows)
    for (const col of row.columns)
      for (const block of col.blocks)
        if (block.type === 'button') block.href = 'https://example.com';
  const saved = await page.request.put(`/api/designs/${designId}`, {
    data: { revision: design.revision, document: design.document },
    headers: { origin },
  });
  expect(saved.status(), await saved.text()).toBe(200);
  await page.reload();

  // Then tag them, save and publish.
  await page.getByRole('button', { name: /^Add a step after “Welcome/ }).click();
  await page.getByRole('menuitem', { name: 'Add tag' }).click();
  await expect(workflow.getByText('Add “Welcomed”')).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'Close step settings' }).click();
  // The sender domain is not verified here (a warning, not a problem).
  await expect(
    page.getByText('Ready to publish once you have checked the warnings.'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText('Active', { exact: true })).toBeVisible();

  // A new subscriber goes through it: the worker sends the email for real (to the sink).
  const reader = uniqueEmail('reader');
  await post('/api/contacts', {
    email: reader,
    firstName: 'Rae',
    subscriptions: [{ audienceId: audience, status: 'subscribed' }],
    consentAttested: true,
  });
  const delivered = await waitForEmail(reader, /^Welcome Rae$/);
  expect(delivered.listUnsubscribePost).toBe('List-Unsubscribe=One-Click');

  // History shows the contact finished, step by step.
  await page.getByRole('button', { name: 'History' }).click();
  await expect(async () => {
    await page.getByRole('combobox', { name: 'Show' }).selectOption({ label: 'Completed' });
    await expect(page.getByRole('link', { name: 'Rae' })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000, intervals: [2_000] });
  await page.getByRole('button', { name: 'Steps' }).click();
  await expect(page.getByText('Done: Queued for sending.')).toBeVisible();

  // Campaign lists do not show the automation's email.
  await page.goto('/app/campaigns');
  await expect(page.getByText('No campaigns yet.', { exact: false })).toBeVisible();
});
