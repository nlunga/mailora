import { expect, test } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PASSWORD, linkPath, registerViaUi, uniqueEmail, waitForEmail } from './helpers';

/**
 * Captures real application screenshots for the documentation.
 * Run with: npm run e2e:screenshots
 */
const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../docs/screenshots');

test('capture documentation screenshots', async ({ page, browser }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/login');
  await page.getByRole('heading', { name: 'Sign in to Mailora' }).waitFor();
  await page.screenshot({ path: `${OUT}/auth/login.png` });
  await page.goto('/register');
  await page.getByRole('heading', { name: 'Create your Mailora account' }).waitFor();
  await page.screenshot({ path: `${OUT}/auth/register.png` });

  await page.goto('/forgot-password');
  await page.getByRole('heading', { name: 'Reset your password' }).waitFor();
  await page.screenshot({ path: `${OUT}/auth/forgot-password.png` });

  const ownerEmail = uniqueEmail('screens');
  await registerViaUi(page, {
    name: 'Ada Lovelace',
    email: ownerEmail,
    organisationName: 'Analytical Engines',
  });
  await page.getByRole('heading', { name: 'Welcome, Ada' }).waitFor();
  await page.getByText('Confirm your email address.').waitFor();
  await page.screenshot({ path: `${OUT}/shell/overview-unverified.png` });

  await page.goto(linkPath(await waitForEmail(ownerEmail, /Verify your email/), '/verify-email'));
  await page.getByText('Your email address is verified.').waitFor();
  await page.screenshot({ path: `${OUT}/auth/email-verified.png` });

  await page.goto('/app');
  await page.getByRole('heading', { name: 'Welcome, Ada' }).waitFor();
  await page.screenshot({ path: `${OUT}/shell/overview-desktop.png` });

  // Team management with a joined member and a pending invitation.
  const memberEmail = uniqueEmail('charles');
  await page.goto('/app/settings/team');
  await page.getByLabel('Email address').fill(memberEmail);
  await page.getByLabel('Role').selectOption({ label: 'Campaign Manager' });
  await page.getByRole('button', { name: 'Send invitation', exact: true }).click();
  await page.getByText(`Invitation sent to ${memberEmail}.`).waitFor();
  const invitation = await waitForEmail(memberEmail, /invited you/);

  const guest = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const guestPage = await guest.newPage();
  await guestPage.goto(linkPath(invitation, '/invite'));
  await guestPage.getByRole('heading', { name: 'Join Analytical Engines' }).waitFor();
  await guestPage.screenshot({ path: `${OUT}/organisations/accept-invitation.png` });
  await guestPage.getByLabel('Your name').fill('Charles Babbage');
  await guestPage.getByLabel('Password').fill(PASSWORD);
  await guestPage.getByRole('button', { name: 'Create account and join' }).click();
  await guestPage.getByText("You're working in Analytical Engines.").waitFor();
  await guest.close();

  await page.getByLabel('Email address').fill(uniqueEmail('mary'));
  await page.getByLabel('Role').selectOption({ label: 'Designer' });
  await page.getByRole('button', { name: 'Send invitation', exact: true }).click();
  await page.getByRole('heading', { name: 'Pending invitations' }).waitFor();
  await page.reload();
  await page.getByLabel('Role for Charles Babbage').waitFor();
  await page.screenshot({ path: `${OUT}/organisations/team-desktop.png`, fullPage: true });
  await page.goto('/app/organisations/new');
  await page.getByRole('heading', { name: 'New organisation' }).waitFor();
  await page.screenshot({ path: `${OUT}/organisations/new-organisation.png` });

  // Contacts and audiences, seeded through the UI's own API (same session).
  const post = async (url: string, data: unknown) => {
    const res = await page.request.post(url, {
      data,
      headers: { origin: new URL(page.url()).origin },
    });
    expect(res.status(), await res.text()).toBe(201);
    return ((await res.json()) as { id: string }).id;
  };
  const newsletter = await post('/api/audiences', {
    name: 'Newsletter',
    description: 'Monthly product news',
  });
  const updates = await post('/api/audiences', { name: 'Product updates', doubleOptIn: false });
  const vip = await post('/api/tags', { name: 'VIP' });
  await post('/api/tags', { name: 'Trade show 2026' });
  const company = await post('/api/custom-fields', {
    label: 'Company',
    key: 'company',
    type: 'text',
  });
  await post('/api/custom-fields', { label: 'Seats', key: 'seats', type: 'number' });
  const people: Array<[string, string, string]> = [
    ['grace@navy.example', 'Grace', 'Hopper'],
    ['alan@bletchley.example', 'Alan', 'Turing'],
    ['katherine@nasa.example', 'Katherine', 'Johnson'],
    ['edsger@eindhoven.example', 'Edsger', 'Dijkstra'],
    ['barbara@mit.example', 'Barbara', 'Liskov'],
  ];
  for (const [i, [email, firstName, lastName]] of people.entries()) {
    await post('/api/contacts', {
      email,
      firstName,
      lastName,
      tagIds: i % 2 === 0 ? [vip] : [],
      subscriptions: [{ audienceId: newsletter, status: i === 3 ? 'pending' : 'subscribed' }],
      consentAttested: true,
    });
  }
  const featured = await post('/api/contacts', {
    email: 'ada@analytical.example',
    firstName: 'Ada',
    lastName: 'Lovelace',
    attributes: { [company]: 'Analytical Engines' },
    tagIds: [vip],
    subscriptions: [
      { audienceId: newsletter, status: 'subscribed' },
      { audienceId: updates, status: 'pending' },
    ],
    consentAttested: true,
  });

  await page.goto('/app/contacts');
  await page.getByRole('link', { name: 'Ada Lovelace' }).waitFor();
  await page.screenshot({ path: `${OUT}/contacts/contacts-desktop.png`, fullPage: true });
  await page.getByLabel('Select ada@analytical.example').check();
  await page.getByLabel('Select grace@navy.example').check();
  await page.getByRole('region', { name: 'Bulk actions' }).waitFor();
  await page.screenshot({ path: `${OUT}/contacts/bulk-actions.png` });
  await page.goto(`/app/contacts/${featured}`);
  await page.getByRole('heading', { name: 'Ada Lovelace' }).waitFor();
  await page.getByText('Subscribed to Newsletter').waitFor();
  // A viewport as tall as the page keeps the sticky sidebar full height in the capture.
  await page.setViewportSize({ width: 1280, height: 1180 });
  await page.screenshot({ path: `${OUT}/contacts/contact-detail-desktop.png` });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/app/contacts/new');
  await page.getByRole('heading', { name: 'Add contact' }).waitFor();
  await page.getByLabel('Newsletter').waitFor();
  await page.screenshot({ path: `${OUT}/contacts/new-contact.png`, fullPage: true });
  await page.goto('/app/audiences');
  await page.getByRole('link', { name: 'Product updates' }).waitFor();
  await page.screenshot({ path: `${OUT}/contacts/audiences-desktop.png`, fullPage: true });
  await page.goto('/app/contacts/settings');
  await page.getByText('{{seats}}').waitFor();
  await page.screenshot({ path: `${OUT}/contacts/fields-and-tags.png`, fullPage: true });

  // Import: mapping step, a finished import, and the history.
  const csv = [
    'Email,First name,Last name,Company,Seats',
    'linus@kernel.example,Linus,Torvalds,Kernel Org,12',
    'margaret@apollo.example,Margaret,Hamilton,MIT,40',
    'tim@cern.example,Tim,Berners-Lee,CERN,many',
    'not-an-email,Broken,Row,,',
    'dennis@bell.example,Dennis,Ritchie,Bell Labs,3',
  ].join('\n');
  const uploadRes = await page.request.post('/api/imports?fileName=conference-leads.csv', {
    data: Buffer.from(csv),
    headers: { origin: new URL(page.url()).origin, 'content-type': 'text/csv' },
  });
  expect(uploadRes.status(), await uploadRes.text()).toBe(201);
  const importId = ((await uploadRes.json()) as { id: string }).id;
  await page.goto(`/app/contacts/imports/${importId}`);
  await page.getByLabel('Import “Seats” as').waitFor();
  await page.getByLabel('Add to audience').selectOption({ label: 'Newsletter' });
  await page.screenshot({ path: `${OUT}/contacts/import-mapping-desktop.png`, fullPage: true });
  await page.getByRole('button', { name: 'Import 5 rows' }).click();
  await page.getByRole('heading', { name: 'Import finished' }).waitFor({ timeout: 30_000 });
  await page.screenshot({ path: `${OUT}/contacts/import-result.png`, fullPage: true });
  await page.goto('/app/contacts/imports');
  await page.getByRole('link', { name: /conference-leads\.csv/ }).waitFor();
  await page.screenshot({ path: `${OUT}/contacts/imports-desktop.png`, fullPage: true });

  const segment = await post('/api/segments', {
    name: 'Engaged VIPs',
    description: 'VIP subscribers, or anyone added this month',
    definition: {
      match: 'any',
      groups: [
        {
          match: 'all',
          conditions: [
            { kind: 'tag', op: 'has', tagId: vip },
            { kind: 'audience', op: 'in', audienceId: newsletter, state: 'subscribed' },
          ],
        },
        { match: 'all', conditions: [{ kind: 'created', op: 'in_last_days', value: 30 }] },
      ],
    },
  });
  await post('/api/segments', {
    name: 'Not yet confirmed',
    definition: {
      match: 'all',
      groups: [
        {
          match: 'all',
          conditions: [{ kind: 'audience', op: 'in', audienceId: newsletter, state: 'pending' }],
        },
      ],
    },
  });
  await page.goto(`/app/segments/${segment}`);
  await page.getByText('contacts match').waitFor();
  await page.screenshot({ path: `${OUT}/segments/segment-editor-desktop.png`, fullPage: true });
  await page.goto('/app/segments');
  await page.getByRole('button', { name: 'Count contacts in Engaged VIPs' }).click();
  await page.getByText(/just now/).waitFor();
  await page.screenshot({ path: `${OUT}/segments/segments-desktop.png`, fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  const mobileUpload = await page.request.post('/api/imports?fileName=more-leads.csv', {
    data: Buffer.from(csv),
    headers: { origin: new URL(page.url()).origin, 'content-type': 'text/csv' },
  });
  expect(mobileUpload.status()).toBe(201);
  await page.goto(`/app/contacts/imports/${((await mobileUpload.json()) as { id: string }).id}`);
  await page.getByLabel('Import “Seats” as').waitFor();
  await page.screenshot({ path: `${OUT}/contacts/import-mapping-mobile.png`, fullPage: true });
  await page.goto('/app/contacts');
  await page.getByRole('link', { name: 'Ada Lovelace' }).waitFor();
  await page.screenshot({ path: `${OUT}/contacts/contacts-mobile.png`, fullPage: true });
  await page.goto(`/app/contacts/${featured}`);
  await page.getByRole('heading', { name: 'Ada Lovelace' }).waitFor();
  await page.screenshot({ path: `${OUT}/contacts/contact-detail-mobile.png`, fullPage: true });
  await page.goto(`/app/segments/${segment}`);
  await page.getByText('contacts match').waitFor();
  await page.screenshot({ path: `${OUT}/segments/segment-editor-mobile.png`, fullPage: true });

  await page.goto('/app');
  await page.getByRole('heading', { name: 'Welcome, Ada' }).waitFor();
  await page.screenshot({ path: `${OUT}/shell/overview-mobile.png` });
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await page.screenshot({ path: `${OUT}/shell/navigation-mobile.png` });
  await page.getByRole('button', { name: 'Close navigation' }).click();
  await page.goto('/app/settings/team');
  await page.getByRole('table', { name: 'Team members' }).waitFor();
  await page.screenshot({ path: `${OUT}/organisations/team-mobile.png`, fullPage: true });
});
