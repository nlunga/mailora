import { expect, test, type Page } from '@playwright/test';
import { openNav, registerViaUi, uniqueEmail } from './helpers';

async function newDesign(page: Page) {
  await registerViaUi(page, {
    name: 'Builder Tester',
    email: uniqueEmail('builder'),
    organisationName: 'Builder Ltd',
  });
  await openNav(page);
  await page.getByRole('link', { name: 'Email designs' }).click();
  await page.getByRole('heading', { name: 'Email designs', exact: true }).waitFor();
  await page.getByRole('button', { name: 'New email design' }).click();
  await page.waitForURL(/\/app\/designs\/[0-9a-f-]{36}\/edit$/);
  await expect(page.getByRole('textbox', { name: 'Heading 1 text' })).toBeVisible();
}

const status = (page: Page) =>
  page.getByRole('status').filter({ hasText: /Saved|Saving|Unsaved|Not saved/ });

test('design an email: drag and drop, inline editing, undo, autosave and preview', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'Drag and drop needs a pointer; the mobile test covers adding by tapping.');
  await newDesign(page);
  const canvas = page.getByRole('main', { name: 'Email canvas' });

  // Inline editing of the heading.
  const heading = page.getByRole('textbox', { name: 'Heading 1 text' });
  await heading.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('Welcome aboard');
  await canvas.click({ position: { x: 5, y: 5 } }); // leave the editor
  await expect(heading).toHaveText('Welcome aboard');

  // Drag a divider from the library to just above the heading.
  await page
    .getByRole('button', { name: 'Add Divider' })
    .dragTo(heading, { targetPosition: { x: 20, y: 2 } });
  await expect(
    page
      .getByRole('complementary', { name: 'Properties' })
      .getByRole('heading', { name: 'Divider', level: 2 }),
  ).toBeVisible();
  const firstBlock = canvas.locator('[data-block-id]').first();
  await expect(firstBlock.locator('hr')).toHaveCount(1);

  // Drag a section between the two rows.
  await page
    .getByRole('button', { name: 'Add Coupon' })
    .dragTo(canvas.locator('[data-row-id]').nth(1), {
      targetPosition: { x: 100, y: 3 },
    });
  await expect(canvas.getByRole('textbox', { name: 'Heading 2 text' })).toHaveText('WELCOME20');
  await expect(canvas.locator('[data-row-id]')).toHaveCount(3);

  // Undo the section, redo it, undo again.
  await page.getByRole('button', { name: 'Undo (Ctrl+Z)' }).click();
  await expect(canvas.locator('[data-row-id]')).toHaveCount(2);
  await page.getByRole('button', { name: 'Redo (Ctrl+Shift+Z)' }).click();
  await expect(canvas.locator('[data-row-id]')).toHaveCount(3);
  await page.getByRole('button', { name: 'Undo (Ctrl+Z)' }).click();
  await expect(canvas.locator('[data-row-id]')).toHaveCount(2);

  // Select the button, give it a link and duplicate it.
  await canvas.getByRole('textbox', { name: 'Button label' }).click();
  const props = page.getByRole('complementary', { name: 'Properties' });
  await props.getByLabel('Link', { exact: true }).fill('javascript:alert(1)');
  await expect(props.getByText('Use a web address')).toBeVisible();
  await props.getByLabel('Link', { exact: true }).fill('https://example.com/offer');
  await page.getByRole('button', { name: 'Duplicate Button' }).click();
  await expect(canvas.getByRole('textbox', { name: 'Button label' })).toHaveCount(2);
  await page.getByRole('button', { name: 'Delete Button' }).click();
  await expect(canvas.getByRole('textbox', { name: 'Button label' })).toHaveCount(1);

  // Autosave, then a reload shows the saved design.
  await expect(status(page)).toHaveText(/^Saved/, { timeout: 10_000 });
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Heading 1 text' })).toHaveText('Welcome aboard');
  await expect(canvas.locator('hr')).toHaveCount(1);
  await canvas.getByRole('textbox', { name: 'Button label' }).click();
  await expect(props.getByLabel('Link', { exact: true })).toHaveValue('https://example.com/offer');

  // The real rendered email, with sample merge data.
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  const frame = page.frameLocator('iframe[title="Email preview"]');
  await expect(frame.getByText('Welcome aboard')).toBeVisible({ timeout: 20_000 });
  await expect(frame.getByText(/Builder Ltd/)).toBeVisible();
  await page.getByRole('radio', { name: 'Mobile' }).click();
  await expect(page.locator('iframe[title="Email preview"]')).toHaveAttribute(
    'style',
    /width: 375px/,
  );
  await page.getByRole('tab', { name: 'Plain text' }).click();
  await expect(page.getByText(/Welcome aboard/)).toBeVisible();
  await page.getByRole('tab', { name: /Checks/ }).click();
  await expect(page.getByText(/preview text|Preview text/i).first()).toBeVisible();
});

test('a save from an out-of-date copy is refused and offers a copy', async ({ page }) => {
  await newDesign(page);
  const id = /designs\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const origin = new URL(page.url()).origin;
  // Someone else saves first.
  const other = await page.request.put(`/api/designs/${id}`, {
    data: { revision: 1, name: 'Renamed elsewhere' },
    headers: { origin },
  });
  expect(other.status()).toBe(200);

  await page.getByLabel('Design name').fill('My name');
  await expect(page.getByText('This design was changed somewhere else.')).toBeVisible({
    timeout: 10_000,
  });
  await page.getByRole('button', { name: 'Save my version as a copy' }).click();
  await page.waitForURL((url) => !url.pathname.includes(id));
  await expect(page.getByLabel('Design name')).toHaveValue('My name (copy)');
});

test('add blocks by tapping, on any screen size', async ({ page }) => {
  await newDesign(page);
  const canvas = page.getByRole('main', { name: 'Email canvas' });
  await canvas.getByRole('textbox', { name: 'Button label' }).click();
  const add = page.getByRole('button', { name: 'Add', exact: true });
  if (await add.isVisible()) await add.click();
  await page.getByRole('button', { name: 'Add Spacer' }).click();
  await expect(canvas.getByText('Spacer, 24 pixels')).toHaveCount(1);
  await expect(status(page).or(page.getByText('Unsaved changes'))).toBeAttached();
});

test('select, move and delete with the keyboard alone', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Keyboard navigation is a desktop concern.');
  await newDesign(page);
  const canvas = page.getByRole('main', { name: 'Email canvas' });
  // Tab from the canvas into the first section, then into its blocks.
  const section = canvas.getByRole('group', { name: /^Section/ }).first();
  await section.focus();
  await expect(page.getByRole('button', { name: 'Move Section down' })).toBeVisible();
  await page.keyboard.press('Tab'); // the section's toolbar
  const block = canvas.getByRole('group', { name: 'Heading block' });
  await block.focus();
  await expect(canvas.getByRole('group', { name: 'Heading block (selected)' })).toBeFocused();
  await page.keyboard.press('Alt+ArrowDown');
  await expect(canvas.locator('[data-block-id]').nth(1)).toContainText('Hello');
  await page.keyboard.press('ControlOrMeta+d');
  await expect(canvas.getByRole('group', { name: /^Heading block/ })).toHaveCount(2);
  await canvas.getByRole('group', { name: 'Heading block (selected)' }).focus();
  await page.keyboard.press('Delete');
  await expect(canvas.getByRole('group', { name: /^Heading block/ })).toHaveCount(1);
  // Delete from an inspector control does not remove the selection.
  await canvas.getByRole('group', { name: /^Button block/ }).focus();
  await page.getByRole('radio', { name: 'Left' }).first().focus();
  await page.keyboard.press('Delete');
  await expect(canvas.getByRole('group', { name: /^Button block/ })).toHaveCount(1);
  // Enter on a block starts editing its text.
  await canvas.getByRole('group', { name: /^Heading block/ }).focus();
  await page.keyboard.press('Enter');
  await expect(canvas.getByRole('textbox', { name: 'Heading 1 text' })).toBeFocused();
});
