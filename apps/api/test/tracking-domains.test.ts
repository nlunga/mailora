/** Custom tracking domains (ADR-0037) and the limit on bad tracking links (AUD-193). */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SendingDomain } from '@mailora/shared';
import {
  TRACKING_READY_BODY,
  checkTrackingHost,
  trackingOrigin,
  type TrackingHostDeps,
} from '../src/delivery/tracking-host.js';
import { signTrackingToken } from '../src/delivery/tracking.js';
import { relayProviderDomains } from '../src/delivery/provider-domains.js';
import { handleDomainCheck } from '../src/jobs/domains.js';
import { INVALID_LINKS_PER_MINUTE } from '../src/modules/analytics/tracking-routes.js';
import { emptyDns, insertReadyDomain, testSecretBox } from './domain-fixtures.js';
import { createTestContext, resetDatabase, type TestContext } from './helpers.js';
import { memberWithRole, tenant } from './tenant-helpers.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx.close());
beforeEach(async () => resetDatabase(ctx.owner));

const fail = (code: string) => async () => {
  throw Object.assign(new Error(code), { code });
};
const tracking = (names: string[] | string, live = true): TrackingHostDeps => ({
  target: 'mail.mailora.example',
  resolver: { resolveCname: typeof names === 'string' ? fail(names) : async () => names },
  probe: vi.fn(async () => live),
});

describe('checkTrackingHost', () => {
  it.each([
    ['ENODATA', true, 'not_found'],
    ['ETIMEOUT', true, 'error'],
    [[], true, 'not_found'],
    [['elsewhere.example'], true, 'mismatch'],
    [['Mail.Mailora.example.'], false, 'awaiting_certificate'],
    [['mail.mailora.example'], true, 'live'],
  ] as const)('%s, answering %s: %s', async (names, live, expected) => {
    const deps = tracking(names as string[] | string, live);
    expect(await checkTrackingHost(deps, 'click.acme.example')).toBe(expected);
    // Nothing is fetched unless the record points at Mailora.
    const pointed = expected === 'live' || expected === 'awaiting_certificate';
    expect(deps.probe).toHaveBeenCalledTimes(pointed ? 1 : 0);
  });

  it('uses the host for links only while it is live', () => {
    const host = 'click.acme.example';
    const origin = (trackingStatus: 'live' | 'mismatch') =>
      trackingOrigin('https://app.example', { trackingHost: host, trackingStatus });
    expect(origin('live')).toBe('https://click.acme.example');
    expect(origin('mismatch')).toBe('https://app.example');
    expect(trackingOrigin('https://app.example', null)).toBe('https://app.example');
  });
});

describe('tracking domain routes', () => {
  const row = async (id: string) =>
    (await ctx.owner.query(`select * from sending_domains where id = $1`, [id])).rows[0];

  it('sets, checks and removes a tracking domain, with an audit trail', async () => {
    const t = await tenant(ctx);
    const { id } = await insertReadyDomain(ctx.owner, t.orgId, 'acme.example');
    const url = `/api/sending-domains/${id}/tracking-host`;

    expect((await t.api('PUT', url, { label: 'a.b' })).statusCode).toBe(400);
    expect((await t.api('PUT', url, { label: 'bounce' })).statusCode).toBe(400);
    const set = await t.api('PUT', url, { label: 'Click' });
    expect(set.statusCode, set.body).toBe(200);
    const view = set.json<SendingDomain>();
    expect(view.tracking).toEqual({ host: 'click.acme.example', status: 'unchecked' });
    expect(view.records.find((r) => r.purpose === 'tracking')).toMatchObject({
      type: 'CNAME',
      name: 'click.acme.example',
      value: 'localhost',
      done: false,
    });

    const job = { organisationId: t.orgId, domainId: id };
    const check = (deps: TrackingHostDeps) =>
      handleDomainCheck(
        {
          db: ctx.database.db,
          // A DNS failure keeps the domain's own DKIM status.
          resolver: { resolveTxt: fail('ETIMEOUT') },
          providerDomains: relayProviderDomains,
          secretBox: testSecretBox,
          tracking: deps,
        },
        job,
      );
    expect(await check(tracking(['mail.mailora.example']))).toMatchObject({ tracking: 'live' });
    expect((await row(id)).tracking_status).toBe('live');
    // A lookup that fails keeps the last answer; a removed record does not.
    await check(tracking('ETIMEOUT'));
    expect((await row(id)).tracking_status).toBe('live');
    await check(tracking('ENOTFOUND'));
    expect((await row(id)).tracking_status).toBe('not_found');

    // A host changed while a check runs keeps its own status.
    await check({
      ...tracking(['mail.mailora.example']),
      probe: async () => {
        expect((await t.api('PUT', url, { label: 'go' })).statusCode).toBe(200);
        return true;
      },
    });
    expect(await row(id)).toMatchObject({
      tracking_host: 'go.acme.example',
      tracking_status: 'unchecked',
    });

    const removed = await t.api('DELETE', url);
    expect(removed.statusCode).toBe(200);
    expect(removed.json<SendingDomain>().tracking).toBeNull();
    const audit = await ctx.owner.query(
      `select action from audit_logs where target_id = $1 order by id`,
      [id],
    );
    expect(audit.rows.map((r) => r.action)).toEqual([
      'sending_domain.tracking_set',
      'sending_domain.tracking_set',
      'sending_domain.tracking_removed',
    ]);
  });

  it('is checked hourly until it is live', async () => {
    const t = await tenant(ctx);
    const { id } = await insertReadyDomain(ctx.owner, t.orgId, 'acme.example');
    const due = async () =>
      (await ctx.owner.query(`select 1 from app_sending_domains_due(10)`)).rowCount;
    await ctx.owner.query(
      `update sending_domains set last_checked_at = now() - interval '55 minutes',
         tracking_host = 'click.acme.example', tracking_status = 'awaiting_certificate',
         tracking_requested_at = now() where id = $1`,
      [id],
    );
    expect(await due()).toBe(1);
    await ctx.owner.query(`update sending_domains set tracking_status = 'live' where id = $1`, [
      id,
    ]);
    expect(await due()).toBe(0);
  });

  it('needs a verified domain and the manage permission', async () => {
    const t = await tenant(ctx);
    const added = await t.api('POST', '/api/sending-domains', { domain: 'new.example' });
    const url = `/api/sending-domains/${added.json<SendingDomain>().id}/tracking-host`;
    const early = await t.api('PUT', url, { label: 'click' });
    expect(early.statusCode).toBe(409);
    expect(early.json().error.code).toBe('DKIM_NOT_VERIFIED');
    const viewer = await memberWithRole(ctx, 'read_only');
    const own = await insertReadyDomain(ctx.owner, viewer.owner.orgId, 'acme.example');
    const theirs = `/api/sending-domains/${own.id}/tracking-host`;
    expect((await viewer.api('PUT', theirs, { label: 'click' })).statusCode).toBe(403);
    expect((await viewer.api('DELETE', theirs)).statusCode).toBe(403);
  });

  it('checks nothing without a tracking domain', async () => {
    const t = await tenant(ctx);
    const { id } = await insertReadyDomain(ctx.owner, t.orgId, 'acme.example');
    const deps = tracking(['mail.mailora.example']);
    const outcome = await handleDomainCheck(
      {
        db: ctx.database.db,
        resolver: emptyDns,
        providerDomains: relayProviderDomains,
        secretBox: testSecretBox,
        tracking: deps,
      },
      { organisationId: t.orgId, domainId: id },
    );
    expect(outcome).not.toHaveProperty('tracking');
    expect(deps.probe).not.toHaveBeenCalled();
  });
});

describe('tracking requests', () => {
  const get = (url: string, remoteAddress: string) =>
    ctx.app.inject({ method: 'GET', url, remoteAddress });

  it('answers the readiness check', async () => {
    const res = await get('/api/t/ready', '192.0.2.1');
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe(TRACKING_READY_BODY);
  });

  it('limits made-up links per address, together, without touching real ones', async () => {
    const from = '192.0.2.77';
    const statuses: number[] = [];
    for (let i = 0; i <= INVALID_LINKS_PER_MINUTE; i += 1) {
      statuses.push((await get(`/api/t/c/made-up-${i}/0`, from)).statusCode);
    }
    expect(statuses.slice(0, -1).every((s) => s === 404)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
    // Another address, and a correctly signed link from the same one, still answer.
    expect((await get('/api/t/c/made-up/0', '192.0.2.78')).statusCode).toBe(404);
    const token = signTrackingToken(ctx.app.config.UNSUBSCRIBE_SECRET, {
      organisationId: '0b7c6c7e-3f7a-4a35-9d3b-2f0f6d6c1a11',
      campaignId: '5f1e2d3c-4b5a-4678-9abc-def012345678',
      recipientId: 1,
    });
    expect((await get(`/api/t/c/${token}/0`, from)).statusCode).toBe(404);
  });
});
