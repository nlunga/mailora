import { deflateSync } from 'node:zlib';
import { expect, test, type Page } from '@playwright/test';
import { openNav, registerViaUi, uniqueEmail } from './helpers';

/** A real PNG, made here (an RGB gradient, `width` × `height`). */
function png(width: number, height: number): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * (width * 3 + 1) + 1 + x * 3;
      rows[i] = (x * 255) / width;
      rows[i + 1] = (y * 255) / height;
      rows[i + 2] = 160;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function signUp(page: Page) {
  await registerViaUi(page, {
    name: 'Image Tester',
    email: uniqueEmail('images'),
    organisationName: 'Pictures Ltd',
  });
}

/** Sign up, upload a 1600 px wide PNG and give it a name and alt text. */
async function uploadBanner(page: Page) {
  await signUp(page);
  await openNav(page);
  await page.getByRole('link', { name: 'Images', exact: true }).click();
  await page.getByRole('heading', { name: 'Images', exact: true }).waitFor();
  await expect(page.getByText('No images yet')).toBeVisible();

  // Upload: a 1600 px wide PNG is stored 1200 px wide and opened.
  await page.locator('input[type=file]').setInputFiles({
    name: 'spring-banner.png',
    mimeType: 'image/png',
    buffer: png(1600, 400),
  });
  const details = page.getByRole('dialog', { name: 'spring banner' });
  await expect(details).toBeVisible();
  await expect(details.getByText('1200×300')).toBeVisible();
  const preview = details.locator('img');
  await expect
    .poll(() =>
      preview.evaluate((img) => (img as unknown as { naturalWidth: number }).naturalWidth),
    )
    .toBe(1200);
  await details.getByRole('textbox', { name: 'Name' }).fill('Spring banner');
  await details.getByRole('textbox', { name: /Default alt text/ }).fill('Flowers in a field');
  await details.getByRole('button', { name: 'Save' }).click();
  await expect(details).toBeHidden();
  await expect(page.getByRole('button', { name: 'Open Spring banner' })).toBeVisible();
}

test('upload an image to the library and describe it', async ({ page }) => {
  await uploadBanner(page);
  await expect(page.getByText(/image storage used/)).toBeVisible();

  // A file that is not an image is refused before it is sent.
  await page.locator('input[type=file]').setInputFiles({
    name: 'notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('hello'),
  });
  await expect(page.getByText(/notes\.txt: upload a JPEG, PNG, GIF or WebP image/)).toBeVisible();
});

test('use a library image in an email', async ({ page, isMobile }) => {
  test.skip(
    isMobile,
    'The builder covers phones by adding blocks by tapping; the library test runs there.',
  );
  await uploadBanner(page);

  // Use it in an email: the image block takes its address and alt text.
  await openNav(page);
  await page.getByRole('link', { name: 'Email designs' }).click();
  await page.getByRole('button', { name: 'New email design' }).click();
  await page.waitForURL(/\/app\/designs\/[0-9a-f-]{36}\/edit$/);
  await page.getByRole('button', { name: 'Add Image', exact: true }).click();
  const properties = page.getByRole('complementary', { name: 'Properties' });
  await properties.getByRole('button', { name: 'Choose from library' }).click();
  const picker = page.getByRole('dialog', { name: 'Choose an image' });
  await picker.getByRole('button', { name: 'Use Spring banner' }).click();
  await expect(picker).toBeHidden();
  await expect(properties.getByRole('textbox', { name: 'Image address' })).toHaveValue(
    /\/i\/[a-z0-9]{2}\/[A-Za-z0-9]{32}\.png$/,
  );
  await expect(properties.getByRole('textbox', { name: 'Alternative text' })).toHaveValue(
    'Flowers in a field',
  );
  const inEmail = page
    .getByRole('main', { name: 'Email canvas' })
    .getByRole('img', { name: 'Flowers in a field' });
  await expect
    .poll(() =>
      inEmail.evaluate((img) => (img as unknown as { naturalWidth: number }).naturalWidth),
    )
    .toBe(1200);
});
