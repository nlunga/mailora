import { expect, test, type Page } from '@playwright/test';
import { openNav, registerViaUi, uniqueEmail, waitForEmail } from './helpers';

async function newDesign(page: Page, email = uniqueEmail('builder')) {
  await registerViaUi(page, {
    name: 'Builder Tester',
    email,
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

/** Every control of the block's bar can be reached: it is inside the canvas and nothing covers it. */
async function expectBarUsable(page: Page) {
  const controls = page.locator('[data-block-bar]').locator('button, select');
  expect(await controls.count()).toBeGreaterThan(4);
  for (const control of await controls.all()) {
    await expect(async () => {
      const area = (await page.locator('[data-canvas]').boundingBox())!;
      const box = (await control.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(area.x);
      expect(box.y).toBeGreaterThanOrEqual(area.y);
      expect(box.x + box.width).toBeLessThanOrEqual(area.x + area.width);
      expect(box.y + box.height).toBeLessThanOrEqual(area.y + area.height);
    }).toPass({ timeout: 3000 });
    await control.click({ trial: true, timeout: 3000 }); // fails if something is on top
  }
}

test('a block has one bar, with its actions beside the text formatting', async ({ page }) => {
  await newDesign(page);
  const canvas = page.getByRole('main', { name: 'Email canvas' });
  const heading = canvas.getByRole('textbox', { name: 'Heading 1 text' });

  // The first block of the email, close to the top of the canvas.
  await heading.click();
  await expect(page.locator('[data-block-bar]')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Bold' })).toBeVisible();
  await expectBarUsable(page);

  // Formatting keeps the selection, also from a control that takes the focus.
  await page.keyboard.press('ControlOrMeta+A');
  await page.getByRole('button', { name: 'Bold' }).click();
  await page.getByRole('button', { name: 'Italic' }).click();
  await expect(heading.locator('i, em')).toHaveCount(1);
  await page.getByRole('button', { name: 'Link', exact: true }).click();
  await page.getByLabel('Link address').fill('https://example.com');
  await expectBarUsable(page);
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(heading.locator('a')).toHaveCount(1);
  await page.getByLabel('Insert merge tag').selectOption({ index: 1 });
  await expect(heading).toContainText('{{');

  // The block's own actions work with one click while its text is being edited.
  await page.getByRole('button', { name: 'Duplicate Heading' }).click();
  await expect(heading).toHaveCount(2);
  await page.getByRole('button', { name: 'Delete Heading' }).click();
  await expect(heading).toHaveCount(1);
  await expect(heading).toContainText('{{');

  // Leaving the block takes the whole bar away.
  await canvas.click({ position: { x: 3, y: 3 } });
  await expect(page.locator('[data-block-bar]')).toHaveCount(0);
});

test('the bar stays on the canvas in narrow columns', async ({ page, isMobile }) => {
  await newDesign(page);
  const canvas = page.getByRole('main', { name: 'Email canvas' });
  const add = page.getByRole('button', { name: 'Add', exact: true });
  if (isMobile) await add.click();
  await page.getByRole('button', { name: 'Add Product grid' }).click();
  if (isMobile) await add.click(); // close the panel
  const texts = canvas.getByRole('textbox', { name: 'Text', exact: true });
  for (let i = 0; i < (await texts.count()); i++) {
    await texts.nth(i).click();
    await expect(page.getByRole('button', { name: 'Bold' })).toBeVisible();
    await expectBarUsable(page);
  }
});

test('send a test of the latest changes from the builder', async ({ page, isMobile }) => {
  const email = uniqueEmail('builder-test');
  await newDesign(page, email);
  await page.getByLabel('Design name').fill('Summer news');
  if (isMobile) {
    await page.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Send test' }).click();
  } else {
    await page.getByRole('button', { name: 'Send test' }).click();
  }
  const dialog = page.getByRole('dialog', { name: 'Send a test' });
  await expect(dialog.getByRole('checkbox', { name: /Builder Tester/ })).toBeChecked();
  await dialog.getByRole('button', { name: 'Send test' }).click();
  await expect(dialog.getByText(/Test on its way to 1 person/)).toBeVisible();
  await waitForEmail(email, /^\[Test\] Summer news$/);
});
