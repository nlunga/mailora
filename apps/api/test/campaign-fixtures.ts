/** Campaign fixtures shared by the campaign and delivery tests. */
import { expect } from 'vitest';
import { starterDocument, type CampaignDetail, type EmailDocument } from '@mailora/shared';
import { insertReadyDomain } from './domain-fixtures.js';
import type { TestContext } from './helpers.js';
import type { Tenant } from './tenant-helpers.js';

export function campaignFixtures(getCtx: () => TestContext) {
  /** The starter email with its button linked: no errors in the checks. */
  function sendableDocument(): EmailDocument {
    const doc = starterDocument();
    for (const row of doc.rows) {
      for (const col of row.columns) {
        for (const block of col.blocks) {
          if (block.type === 'button') block.href = 'https://example.com/read';
        }
      }
    }
    return doc;
  }

  async function created(t: Tenant, url: string, body: Record<string, unknown>) {
    const res = await t.api('POST', url, body);
    expect(res.statusCode, res.body).toBe(201);
    return res.json<{ id: string }>().id;
  }

  async function contact(
    t: Tenant,
    email: string,
    subscriptions: Array<{ audienceId: string; status: string }>,
  ) {
    return created(t, '/api/contacts', {
      email,
      firstName: email.split('@')[0],
      subscriptions,
      consentAttested: true,
    });
  }

  /**
   * Newsletter: ann (subscribed), ben (pending), cat (subscribed, then suppressed),
   * dan (subscribed, unsubscribed later), eve (subscribed, also in Partners).
   */
  async function seeded(t: Tenant) {
    const newsletter = await created(t, '/api/audiences', { name: 'Newsletter' });
    const partners = await created(t, '/api/audiences', { name: 'Partners' });
    const sub = (audienceId: string) => ({ audienceId, status: 'subscribed' });
    const ann = await contact(t, 'ann@example.org', [sub(newsletter)]);
    await contact(t, 'ben@example.org', [{ audienceId: newsletter, status: 'pending' }]);
    const cat = await contact(t, 'cat@example.org', [sub(newsletter)]);
    expect(
      (await t.api('POST', `/api/contacts/${cat}/suppress`, { reason: null })).statusCode,
    ).toBe(200);
    const dan = await contact(t, 'dan@example.org', [sub(newsletter)]);
    await getCtx().owner.query(
      `update audience_memberships set status = 'unsubscribed' where contact_id = $1`,
      [dan],
    );
    const eve = await contact(t, 'eve@example.net', [sub(newsletter), sub(partners)]);
    const design = await created(t, '/api/designs', {
      name: 'Ready',
      document: sendableDocument(),
    });
    // Campaigns send from news@alice.example: a verified sending domain.
    await insertReadyDomain(getCtx().owner, t.orgId, 'alice.example');
    return { newsletter, partners, ann, cat, eve, design };
  }

  async function readyCampaign(t: Tenant, s: Awaited<ReturnType<typeof seeded>>) {
    const id = await created(t, '/api/campaigns', {
      name: 'March news',
      source: { type: 'design', id: s.design },
    });
    const res = await t.api('PATCH', `/api/campaigns/${id}`, {
      fromName: 'Alice Org',
      fromEmail: 'news@alice.example',
      subject: 'Hello {{contact.first_name|there}}',
      audienceId: s.newsletter,
    });
    expect(res.statusCode, res.body).toBe(204);
    return id;
  }

  async function detail(t: Tenant, id: string) {
    const res = await t.api('GET', `/api/campaigns/${id}`);
    expect(res.statusCode, res.body).toBe(200);
    return res.json<CampaignDetail>();
  }

  return { sendableDocument, created, contact, seeded, readyCampaign, detail };
}

export type Seeded = Awaited<ReturnType<ReturnType<typeof campaignFixtures>['seeded']>>;
