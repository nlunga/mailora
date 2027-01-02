import { expect, test, type Page } from '@playwright/test';
import { openNav, registerViaUi, uniqueEmail } from './helpers';

async function signUp(page: Page) {
  await registerViaUi(page, {
    name: 'Template Tester',
    email: uniqueEmail('templates'),
    organisationName: 'Acme Ltd',
  });
}

async function go(page: Page, link: string, heading: string) {
  await openNav(page);
  await page.getByRole('link', { name: link, exact: true }).click();
  await page.getByRole('heading', { name: heading, exact: true }).waitFor();
}

/** The save status (visually hidden on phones, so not found by role there). */
const status = (page: Page) =>
  page.locator('[role="status"]').filter({ hasText: /Saved|Saving|Unsaved|Not saved/ });

test('brand kit, built-in template and saving an email as a template', async ({
  page,
  isMobile,
}) => {
  await signUp(page);

  // A brand kit: the first one becomes the default.
  await go(page, 'Brand kits', 'Brand kits');
  await page.getByRole('button', { name: 'New brand kit' }).click();
  const editor = page.getByRole('dialog', { name: 'New brand kit' });
  await editor.getByRole('textbox', { name: 'Name', exact: true }).fill('Acme');
  await editor.getByRole('textbox', { name: 'Button colour', exact: true }).fill('#e8590c');
  await editor.getByRole('combobox', { name: 'Headings' }).selectOption('georgia');
  await editor.getByRole('button', { name: 'Save brand kit' }).click();
  await expect(editor).toBeHidden();
  await expect(page.getByText('Default', { exact: true })).toBeVisible();

  // The library: search, filter, preview.
  await go(page, 'Templates', 'Templates');
  const cards = page.getByRole('main').getByRole('listitem');
  await expect(cards).toHaveCount(10);
  await page.getByRole('searchbox', { name: 'Search templates' }).fill('welcome');
  await expect(cards).toHaveCount(1);
  await page.getByRole('searchbox', { name: 'Search templates' }).fill('');
  await page.getByRole('combobox', { name: 'Category' }).selectOption('event');
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText('Event invitation');
  await page.getByRole('button', { name: 'Preview Event invitation' }).click();
  const preview = page.getByRole('dialog', { name: 'Preview: Event invitation' });
  // The first render starts the renderer, which takes a while on a small server.
  await expect(preview.locator('iframe[title="Email preview"]')).toBeVisible({ timeout: 15_000 });
  await expect(
    preview.frameLocator('iframe[title="Email preview"]').getByText('An evening with Acme Ltd'),
  ).toBeVisible();
  await preview.getByRole('button', { name: 'Close' }).click();

  // Use a template: the default brand kit is applied.
  await page.getByRole('combobox', { name: 'Category' }).selectOption('welcome');
  await page.getByRole('button', { name: 'Use template' }).click();
  const use = page.getByRole('dialog', { name: 'Use this template' });
  await expect(use.getByRole('combobox', { name: 'Brand kit' })).toHaveValue(/[0-9a-f-]{36}/);
  await use.getByRole('textbox', { name: 'Email name' }).fill('March welcome');
  await use.getByRole('button', { name: 'Create email' }).click();
  await page.waitForURL(/\/app\/designs\/[0-9a-f-]{36}\/edit$/);
  await expect(page.getByRole('textbox', { name: 'Design name' })).toHaveValue('March welcome');
  // The kit's button style replaced the template's.
  const button = page
    .locator('span.inline-block')
    .filter({ has: page.getByRole('textbox', { name: 'Button label' }) });
  await expect(button).toHaveCSS('background-color', 'rgb(232, 89, 12)');
  // Email settings show the brand check (on phones, in the Properties panel).
  if (isMobile) await page.getByRole('button', { name: 'Properties' }).click();
  await expect(page.getByText('Checked against')).toBeVisible();

  // Going off-brand is reported under Issues.
  // (On phones the panel covers the canvas: close it to select, then reopen it.)
  const properties = page.getByRole('button', { name: 'Properties' });
  if (isMobile) await properties.click();
  await page.getByRole('group', { name: /^Button block/ }).click();
  if (isMobile) await properties.click();
  await page.getByRole('textbox', { name: 'Background', exact: true }).fill('#123456');
  await page.getByRole('button', { name: /^Issues/ }).click();
  await expect(
    page.getByRole('button', { name: /The button colour #123456 is not in the “Acme” brand kit/ }),
  ).toBeVisible();
  await expect(status(page)).toHaveText(/^Saved/);

  // Save as template, then find it under "Your templates".
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: /Save as template/ }).click();
  const save = page.getByRole('dialog', { name: 'Save as template' });
  await save.getByRole('textbox', { name: 'Template name' }).fill('House welcome');
  await save.getByRole('combobox', { name: 'Category' }).selectOption('welcome');
  await save.getByRole('button', { name: 'Save template' }).click();
  await expect(save.getByText('Saved.')).toBeVisible();
  await save.getByRole('button', { name: 'Keep editing' }).click();
  await page.getByRole('link', { name: 'Back to email designs' }).click();
  await page.getByRole('heading', { name: 'Email designs', exact: true }).waitFor();
  await go(page, 'Templates', 'Templates');
  await page.getByRole('tab', { name: /Your templates/ }).click();
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText('House welcome');
  await expect(cards.first()).toContainText('Welcome emails');
});

test('saved sections are copied, versioned and updated only when chosen', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'The inspector flow is covered on desktop.');
  await signUp(page);
  const newEmail = async (name: string) => {
    await go(page, 'Email designs', 'Email designs');
    await page.getByRole('button', { name: 'New email design' }).click();
    await page.waitForURL(/\/app\/designs\/[0-9a-f-]{36}\/edit$/);
    await page.getByRole('textbox', { name: 'Design name' }).fill(name);
    return page.url();
  };
  const first = await newEmail('First email');

  // Save the footer section for reuse.
  const canvas = page.getByRole('main', { name: 'Email canvas' });
  await canvas
    .getByRole('group', { name: /^Section/ })
    .last()
    .focus();
  await page.getByRole('button', { name: 'Save as reusable section' }).click();
  await page.getByRole('textbox', { name: 'Section name' }).fill('Legal footer');
  await page.getByRole('combobox', { name: 'Category' }).selectOption('footer');
  await page.getByRole('button', { name: 'Save section' }).click();
  await expect(page.getByText('A copy of Legal footer, version 1.')).toBeVisible();
  await expect(status(page)).toHaveText(/^Saved/);

  // Use it in a second email, change it there and publish version 2.
  await page.getByRole('link', { name: 'Back to email designs' }).click();
  const second = await newEmail('Second email');
  await page.getByRole('button', { name: 'Add Legal footer' }).click();
  await expect(page.getByText('A copy of Legal footer, version 1.')).toBeVisible();
  await page.getByRole('textbox', { name: 'Background', exact: true }).fill('#eeeeee');
  await page.getByRole('button', { name: 'Publish changes as version 2' }).click();
  await expect(page.getByText('A copy of Legal footer, version 2.')).toBeVisible();
  await expect(status(page)).toHaveText(/^Saved/);

  // The first email keeps its copy until someone updates it.
  await page.goto(first);
  await canvas
    .getByRole('group', { name: /^Section/ })
    .last()
    .focus();
  await expect(page.getByText('Version 2 is available.')).toBeVisible();
  // Publishing from the stale copy is not offered; updating is.
  await expect(page.getByRole('button', { name: /Publish changes/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Update to version 2' }).click();
  await expect(page.getByText('A copy of Legal footer, version 2.')).toBeVisible();
  await expect(page.locator('[data-row-id]').last()).toHaveCSS(
    'background-color',
    'rgb(238, 238, 238)',
  );
  await expect(status(page)).toHaveText(/^Saved/);
  expect(second).not.toBe(first);
});

test('name a version and restore it', async ({ page, isMobile }) => {
  test.skip(isMobile, 'The history panel flow is covered on desktop.');
  await signUp(page);
  await go(page, 'Email designs', 'Email designs');
  await page.getByRole('button', { name: 'New email design' }).click();
  await page.waitForURL(/\/app\/designs\/[0-9a-f-]{36}\/edit$/);
  const heading = page.getByRole('textbox', { name: 'Heading 1 text' });
  const canvas = page.getByRole('main', { name: 'Email canvas' });
  const retitle = async (text: string) => {
    await heading.click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type(text);
    await canvas.click({ position: { x: 5, y: 5 } });
  };

  await retitle('First draft heading');
  await page.getByRole('button', { name: 'History' }).click();
  await page.getByRole('textbox', { name: 'Name this version' }).fill('First draft');
  await page.getByRole('button', { name: 'Save named version' }).click();
  const versions = page.getByRole('list', { name: 'Versions' });
  await expect(versions.getByText('First draft', { exact: true })).toBeVisible();

  await retitle('Second draft heading');
  await expect(status(page)).toHaveText(/^Saved/);
  const named = versions.getByRole('listitem').filter({ hasText: 'First draft' });
  await named.getByRole('button', { name: 'Restore' }).click();
  await named.getByRole('button', { name: 'Replace the current design' }).click();
  await expect(page.getByRole('textbox', { name: 'Heading 1 text' })).toHaveText(
    'First draft heading',
  );
  // The replaced state was kept.
  await page.getByRole('button', { name: 'History' }).click();
  await expect(page.getByText('Before a restore')).toBeVisible();
});
