/** Sending domains (slice 14, ADR-0011): API, isolation, checks and provider registration. */
import { createPrivateKey } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { SendingDomain } from '@mailora/shared';
import { dkimRecordName, dkimRecordValue } from '../src/delivery/dkim.js';
import type { TxtResolver } from '../src/delivery/dns-check.js';
import {
  createSesProviderDomains,
  relayProviderDomains,
  type SesIdentity,
  type SesIdentityApi,
} from '../src/delivery/provider-domains.js';
import {
  handleDomainCheck,
  handleDomainRemove,
  type DomainCheckDeps,
} from '../src/jobs/domains.js';
import { QUEUES, type DomainCheckJob } from '../src/jobs/queue.js';
import { withTenant } from '../src/db/tenant.js';
import { readyDomainForSender } from '../src/modules/domains/service.js';
import { sendingDomainsDue } from '../src/jobs/session-cleanup.js';
import { insertReadyDomain, testDkimKey, testSecretBox } from './domain-fixtures.js';
import { createTestContext, resetDatabase, type TestContext } from './helpers.js';
import { memberWithRole, tenant, type Tenant } from './tenant-helpers.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx.close());
beforeEach(async () => resetDatabase(ctx.owner));

async function addDomain(t: Tenant, domain: string): Promise<SendingDomain> {
  const res = await t.api('POST', '/api/sending-domains', { domain });
  expect(res.statusCode, res.body).toBe(201);
  return res.json<SendingDomain>();
}

/** DNS answers from a map of name → TXT strings; `fail` names time out. */
function fakeDns(records: Record<string, string[]>, fail: string[] = []): TxtResolver {
  return {
    resolveTxt: async (name) => {
      if (fail.includes(name)) throw Object.assign(new Error('timeout'), { code: 'ETIMEOUT' });
      const found = records[name];
      if (!found) throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
      return found.map((r) => [r]);
    },
  };
}

function checkDeps(
  resolver: TxtResolver,
  overrides: Partial<DomainCheckDeps> = {},
): DomainCheckDeps {
  return {
    db: ctx.database.db,
    resolver,
    providerDomains: relayProviderDomains,
    secretBox: testSecretBox,
    ...overrides,
  };
}

async function row(id: string) {
  const r = await ctx.owner.query(`select * from sending_domains where id = $1`, [id]);
  return r.rows[0];
}

async function auditActions(id: string) {
  const r = await ctx.owner.query<{ action: string }>(
    `select action from audit_logs where target_id = $1 order by id`,
    [id],
  );
  return r.rows.map((a) => a.action);
}

describe('sending domains API', () => {
  it('adds a domain with a fresh DKIM key, keeps the private key sealed, and queues a check', async () => {
    const t = await tenant(ctx);
    const d = await addDomain(t, 'Mail.Example.COM');
    expect(d).toMatchObject({
      domain: 'mail.example.com',
      ready: false,
      dkim: { status: 'unchecked' },
      checking: true,
    });
    expect(d.dkim.selector).toMatch(/^mailora-[0-9a-f]{8}$/);
    const dkimRecord = d.records.find((r) => r.purpose === 'dkim')!;
    expect(dkimRecord).toMatchObject({
      type: 'TXT',
      name: `${d.dkim.selector}._domainkey.mail.example.com`,
      required: true,
    });
    expect(dkimRecord.value).toMatch(/^v=DKIM1; k=rsa; p=[A-Za-z0-9+/=]{300,}$/);
    // No SPF include configured on this server: none prescribed; DMARC suggested.
    expect(d.records.map((r) => r.purpose)).toEqual(['dkim', 'dmarc']);
    expect(JSON.stringify(d)).not.toMatch(/PRIVATE KEY|privateKey|Enc/);

    const stored = await row(d.id);
    expect(stored.dkim_private_key_enc).toMatch(/^v1\./);
    expect(stored.dkim_private_key_enc).not.toContain('PRIVATE KEY');
    const opened = testSecretBox.open(
      stored.dkim_private_key_enc,
      `sending_domain:${t.orgId}:${d.id}`,
    );
    expect(createPrivateKey(opened).asymmetricKeyDetails?.modulusLength).toBe(2048);
    // Sealed for this row: the same ciphertext does not open for another.
    expect(() =>
      testSecretBox.open(stored.dkim_private_key_enc, `sending_domain:${t.orgId}:other`),
    ).toThrow();

    const jobs = await ctx.owner.query<{ data: DomainCheckJob; singleton_key: string }>(
      `select data, singleton_key from pgboss.job where name = $1`,
      [QUEUES.domainCheck.name],
    );
    expect(jobs.rows).toEqual([
      { data: { organisationId: t.orgId, domainId: d.id }, singleton_key: d.id },
    ]);
    expect(await auditActions(d.id)).toEqual(['sending_domain.created']);

    const list = await t.api('GET', '/api/sending-domains');
    expect(list.json<{ domains: SendingDomain[] }>().domains.map((x) => x.id)).toEqual([d.id]);
  });

  it('rejects addresses, URLs, IPs and reserved names, and duplicates', async () => {
    const t = await tenant(ctx);
    for (const domain of [
      'news@example.com',
      'https://example.com',
      '10.0.0.1',
      'localhost',
      'example',
    ]) {
      const res = await t.api('POST', '/api/sending-domains', { domain });
      expect(res.statusCode, domain).toBe(400);
    }
    await addDomain(t, 'example.com');
    const dup = await t.api('POST', '/api/sending-domains', { domain: 'EXAMPLE.com' });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error.code).toBe('DOMAIN_EXISTS');
  });

  it('limits domains per organisation', async () => {
    const t = await tenant(ctx);
    for (let i = 0; i < 9; i += 1) await insertReadyDomain(ctx.owner, t.orgId, `d${i}.example`);
    await addDomain(t, 'tenth.example');
    const res = await t.api('POST', '/api/sending-domains', { domain: 'eleventh.example' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('LIMIT_REACHED');
  });

  it('refuses a domain another organisation already sends from, but not one it only added', async () => {
    const a = await tenant(ctx, 'Alice');
    const b = await tenant(ctx, 'Bob');
    await insertReadyDomain(ctx.owner, b.orgId, 'shared.example');
    const res = await a.api('POST', '/api/sending-domains', { domain: 'shared.example' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('DOMAIN_IN_USE');
    // Only added (unverified) elsewhere: either may verify it by publishing its record.
    await addDomain(b, 'pending.example');
    await addDomain(a, 'pending.example');
  });

  it('keeps domains private to their organisation', async () => {
    const a = await tenant(ctx, 'Alice');
    const b = await tenant(ctx, 'Bob');
    const d = await addDomain(a, 'alice.example');
    expect((await b.api('GET', `/api/sending-domains/${d.id}`)).statusCode).toBe(404);
    expect((await b.api('POST', `/api/sending-domains/${d.id}/check`)).statusCode).toBe(404);
    expect((await b.api('DELETE', `/api/sending-domains/${d.id}`)).statusCode).toBe(404);
    const list = await b.api('GET', '/api/sending-domains');
    expect(list.json<{ domains: SendingDomain[] }>().domains).toEqual([]);
    expect((await a.api('GET', `/api/sending-domains/${d.id}`)).statusCode).toBe(200);
  });

  it('lets every member read domains but only owners and admins change them', async () => {
    const { owner, api: memberApi } = await memberWithRole(ctx, 'campaign_manager');
    const member = { api: memberApi };
    const d = await addDomain(owner, 'olive.example');
    expect((await member.api('GET', '/api/sending-domains')).statusCode).toBe(200);
    expect((await member.api('GET', '/api/deliverability')).statusCode).toBe(200);
    expect(
      (await member.api('POST', '/api/sending-domains', { domain: 'x.example' })).statusCode,
    ).toBe(403);
    expect((await member.api('POST', `/api/sending-domains/${d.id}/check`)).statusCode).toBe(403);
    expect((await member.api('DELETE', `/api/sending-domains/${d.id}`)).statusCode).toBe(403);
    const admin = await memberWithRole(ctx, 'admin');
    await addDomain({ ...admin.owner, api: admin.api }, 'admin.example');
  });

  it('"Check now" queues a check and shows the domain as checking until it runs', async () => {
    const t = await tenant(ctx);
    const d = await addDomain(t, 'alice.example');
    await handleDomainCheck(checkDeps(fakeDns({})), { organisationId: t.orgId, domainId: d.id });
    const after = await t.api('GET', `/api/sending-domains/${d.id}`);
    expect(after.json<SendingDomain>()).toMatchObject({
      checking: false,
      dkim: { status: 'not_found' },
    });
    await ctx.owner.query(`delete from pgboss.job where name = $1`, [QUEUES.domainCheck.name]);

    const res = await t.api('POST', `/api/sending-domains/${d.id}/check`);
    expect(res.statusCode).toBe(200);
    expect(res.json<SendingDomain>().checking).toBe(true);
    const jobs = await ctx.owner.query(`select 1 from pgboss.job where name = $1`, [
      QUEUES.domainCheck.name,
    ]);
    expect(jobs.rowCount).toBe(1);

    // A check that never ran stops showing as in progress after 10 minutes.
    await ctx.owner.query(
      `update sending_domains set check_requested_at = now() - interval '11 minutes' where id = $1`,
      [d.id],
    );
    const stale = await t.api('GET', `/api/sending-domains/${d.id}`);
    expect(stale.json<SendingDomain>().checking).toBe(false);
  });

  it('will not remove a domain that scheduled or sending campaigns use', async () => {
    const t = await tenant(ctx);
    const d = await addDomain(t, 'alice.example');
    const campaign = await t.api('POST', '/api/campaigns', { name: 'News' });
    const id = campaign.json<{ id: string }>().id;
    await ctx.owner.query(
      `update campaigns set from_email = 'news@mail.alice.example', status = 'sending' where id = $1`,
      [id],
    );
    const refused = await t.api('DELETE', `/api/sending-domains/${d.id}`);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.code).toBe('DOMAIN_IN_USE_BY_CAMPAIGNS');

    // A finished campaign does not hold it; nor does a lookalike domain.
    await ctx.owner.query(`update campaigns set status = 'completed' where id = $1`, [id]);
    const other = await t.api('POST', '/api/campaigns', { name: 'Lookalike' });
    await ctx.owner.query(
      `update campaigns set from_email = 'x@notalice.example', status = 'sending' where id = $1`,
      [other.json<{ id: string }>().id],
    );
    const res = await t.api('DELETE', `/api/sending-domains/${d.id}`);
    expect(res.statusCode).toBe(204);
    expect(await row(d.id)).toBeUndefined();
    const jobs = await ctx.owner.query<{ data: unknown }>(
      `select data from pgboss.job where name = $1`,
      [QUEUES.domainRemove.name],
    );
    expect(jobs.rows).toEqual([
      { data: { domain: 'alice.example', selector: d.dkim.selector, otherSelectors: [] } },
    ]);
    expect(await auditActions(d.id)).toEqual(['sending_domain.created', 'sending_domain.deleted']);
  });
});

describe('which domain signs a sender (AUD-178)', () => {
  it('covers subdomains, except under strict DKIM alignment, and says so', async () => {
    const t = await tenant(ctx);
    const { id } = await insertReadyDomain(ctx.owner, t.orgId, 'example.com');
    const signer = (from: string) =>
      withTenant(ctx.database.db, { organisationId: t.orgId, userId: null }, (tx) =>
        readyDomainForSender(tx, t.orgId, from),
      ).then((d) => d?.domain ?? null);
    expect(await signer('news@mail.example.com')).toBe('example.com');
    await ctx.owner.query(
      `update sending_domains set dmarc_detail = 'strict_alignment' where id = $1`,
      [id],
    );
    expect(await signer('hello@example.com')).toBe('example.com');
    expect(await signer('news@mail.example.com')).toBeNull();
    const [view] = (await t.api('GET', '/api/sending-domains')).json<{ domains: SendingDomain[] }>()
      .domains;
    expect(view!.issues.map((i) => i.code)).toContain('DMARC_STRICT_ALIGNMENT');
  });
});

describe('domain checks', () => {
  async function published(t: Tenant, domain: string) {
    const d = await addDomain(t, domain);
    const stored = await row(d.id);
    const dkim = {
      [dkimRecordName(d.dkim.selector, domain)]: [dkimRecordValue(stored.dkim_public_key)],
    };
    return { d, dkim };
  }

  it('verifies a domain once its DKIM record is published, and notices when it goes', async () => {
    const t = await tenant(ctx);
    const { d, dkim } = await published(t, 'alice.example');
    const job = { organisationId: t.orgId, domainId: d.id };

    expect(await handleDomainCheck(checkDeps(fakeDns({})), job)).toMatchObject({
      ready: false,
      dkim: 'not_found',
      spf: 'missing',
      dmarc: 'missing',
    });
    const dns = fakeDns({
      ...dkim,
      'alice.example': ['v=spf1 include:_spf.example.net ~all'],
      '_dmarc.alice.example': ['v=DMARC1; p=quarantine'],
    });
    expect(await handleDomainCheck(checkDeps(dns), job)).toMatchObject({
      ready: true,
      dkim: 'verified',
      spf: 'ok',
      dmarc: 'quarantine',
    });
    const verified = await row(d.id);
    expect(verified.provider_status).toBe('not_applicable');
    expect(verified.verified_at).not.toBeNull();
    expect((await t.api('GET', `/api/sending-domains/${d.id}`)).json<SendingDomain>().ready).toBe(
      true,
    );

    // A lookup that times out keeps the last known result.
    const flaky = fakeDns({}, [dkimRecordName(d.dkim.selector, 'alice.example'), 'alice.example']);
    expect(await handleDomainCheck(checkDeps(flaky), job)).toMatchObject({
      ready: true,
      dkim: 'verified',
      spf: 'ok',
    });

    // The record removed: no longer ready (verified_at remembers it was).
    expect(await handleDomainCheck(checkDeps(fakeDns({})), job)).toMatchObject({
      ready: false,
      dkim: 'not_found',
    });
    expect((await row(d.id)).verified_at).not.toBeNull();
    expect(await auditActions(d.id)).toEqual([
      'sending_domain.created',
      'sending_domain.verified',
      'sending_domain.verification_lost',
    ]);
  });

  it('reports a record with a different key as a mismatch', async () => {
    const t = await tenant(ctx);
    const d = await addDomain(t, 'alice.example');
    const other = await testDkimKey();
    const dns = fakeDns({
      [dkimRecordName(d.dkim.selector, 'alice.example')]: [dkimRecordValue(other.publicKey)],
    });
    expect(
      await handleDomainCheck(checkDeps(dns), { organisationId: t.orgId, domainId: d.id }),
    ).toMatchObject({ ready: false, dkim: 'mismatch' });
    const view = (await t.api('GET', `/api/sending-domains/${d.id}`)).json<SendingDomain>();
    expect(view.issues.map((i) => i.code)).toContain('DKIM_MISMATCH');
  });

  it('skips a deleted domain', async () => {
    const t = await tenant(ctx);
    expect(
      await handleDomainCheck(checkDeps(fakeDns({})), {
        organisationId: t.orgId,
        domainId: '00000000-0000-4000-8000-000000000000',
      }),
    ).toEqual({ status: 'skipped', reason: 'domain deleted' });
  });

  it('lists unchecked and stale domains for the hourly sweep', async () => {
    const t = await tenant(ctx);
    const fresh = await insertReadyDomain(ctx.owner, t.orgId, 'fresh.example');
    const stale = await insertReadyDomain(ctx.owner, t.orgId, 'stale.example');
    await ctx.owner.query(
      `update sending_domains set last_checked_at = now() - interval '2 days' where id = $1`,
      [stale.id],
    );
    const added = await addDomain(t, 'new.example');
    const due = (await sendingDomainsDue(ctx.database.db)).map((d) => d.domainId);
    expect(due).toEqual(expect.arrayContaining([stale.id, added.id]));
    expect(due).not.toContain(fresh.id);
  });

  describe('with Amazon SES', () => {
    function fakeSes(existing: SesIdentity | null = null) {
      const calls: string[] = [];
      let identity = existing;
      const created: Array<{ selector: string; privateKeyBase64: string }> = [];
      let mailFromFails: string | null = null;
      const api: SesIdentityApi = {
        getEmailIdentity: async (domain) => {
          calls.push(`get:${domain}`);
          return identity;
        },
        createEmailIdentity: async (input) => {
          calls.push(`create:${input.domain}`);
          created.push(input);
          identity = {
            verifiedForSending: false,
            dkimStatus: 'PENDING',
            signingOrigin: 'EXTERNAL',
            tokens: [input.selector],
            mailFromDomain: null,
            mailFromStatus: null,
            mailFromBehavior: null,
          };
          return identity;
        },
        deleteEmailIdentity: async (domain) => {
          calls.push(`delete:${domain}`);
          identity = null;
        },
        putDkimSigningAttributes: async (input) => {
          calls.push(`put:${input.domain}`);
          identity = { ...identity!, dkimStatus: 'PENDING' };
        },
        putMailFromAttributes: async (input) => {
          calls.push(`mail-from:${input.mailFromDomain}`);
          if (mailFromFails) throw Object.assign(new Error('x'), { name: mailFromFails });
          identity = {
            ...identity!,
            mailFromDomain: input.mailFromDomain,
            mailFromStatus: 'PENDING',
            mailFromBehavior: 'USE_DEFAULT_VALUE',
          };
        },
      };
      return {
        api,
        calls,
        created,
        verify: () => {
          identity = { ...identity!, verifiedForSending: true, dkimStatus: 'SUCCESS' };
        },
        fail: () => {
          identity = { ...identity!, verifiedForSending: false, dkimStatus: 'FAILED' };
        },
        mailFrom: (mailFromStatus: string, mailFromBehavior: string | null = null) => {
          identity = { ...identity!, mailFromStatus, mailFromBehavior };
        },
        behaviour: () => identity?.mailFromBehavior,
        failMailFrom: (name = 'TooManyRequestsException') => {
          mailFromFails = name;
        },
      };
    }

    it('registers the domain with its own DKIM key once verified, and is ready when SES agrees', async () => {
      const t = await tenant(ctx);
      const { d, dkim } = await published(t, 'alice.example');
      const job = { organisationId: t.orgId, domainId: d.id };
      const ses = fakeSes();
      const deps = checkDeps(fakeDns(dkim), { providerDomains: createSesProviderDomains(ses.api) });

      // Not registered before DKIM proves control.
      await handleDomainCheck(
        checkDeps(fakeDns({}), { providerDomains: createSesProviderDomains(ses.api) }),
        job,
      );
      expect(ses.calls).toEqual([]);

      expect(await handleDomainCheck(deps, job)).toMatchObject({ ready: false, dkim: 'verified' });
      expect(ses.calls).toEqual(['get:alice.example', 'create:alice.example']);
      expect(ses.created[0]!.selector).toBe(d.dkim.selector);
      // SES takes the PKCS#1 body of the same key.
      const pem = `-----BEGIN RSA PRIVATE KEY-----\n${ses.created[0]!.privateKeyBase64}\n-----END RSA PRIVATE KEY-----`;
      expect(createPrivateKey(pem).asymmetricKeyDetails?.modulusLength).toBe(2048);
      const pending = (await t.api('GET', `/api/sending-domains/${d.id}`)).json<SendingDomain>();
      expect(pending.provider.status).toBe('pending');
      expect(pending.issues.map((i) => i.code)).toContain('PROVIDER_PENDING');

      ses.verify();
      expect(await handleDomainCheck(deps, job)).toMatchObject({ ready: true });
      expect(ses.calls.filter((c) => c.startsWith('create'))).toHaveLength(1);

      await handleDomainRemove(
        { providerDomains: createSesProviderDomains(ses.api) },
        {
          domain: 'alice.example',
          selector: d.dkim.selector,
        },
      );
      expect(ses.calls.at(-1)).toBe('delete:alice.example');
    });

    it('keeps a verified domain ready through a provider outage, and asks SES to look again after it gave up', async () => {
      const t = await tenant(ctx);
      const { d, dkim } = await published(t, 'alice.example');
      const job = { organisationId: t.orgId, domainId: d.id };
      const ses = fakeSes();
      const deps = checkDeps(fakeDns(dkim), { providerDomains: createSesProviderDomains(ses.api) });
      await handleDomainCheck(deps, job);
      ses.verify();
      expect(await handleDomainCheck(deps, job)).toMatchObject({ ready: true });

      const down: SesIdentityApi = {
        ...ses.api,
        getEmailIdentity: async () => {
          throw Object.assign(new Error('slow down'), { name: 'TooManyRequestsException' });
        },
      };
      expect(
        await handleDomainCheck(
          checkDeps(fakeDns(dkim), { providerDomains: createSesProviderDomains(down) }),
          job,
        ),
      ).toMatchObject({ ready: true });
      expect(await row(d.id)).toMatchObject({ provider_status: 'verified' });
      expect(await auditActions(d.id)).not.toContain('sending_domain.verification_lost');

      ses.fail();
      expect(await handleDomainCheck(deps, job)).toMatchObject({ ready: false });
      expect(ses.calls.at(-1)).toBe('put:alice.example');
      expect(await row(d.id)).toMatchObject({ provider_status: 'pending' });
    });

    it('a deletion waits for a registration in progress, so the identity is always removed', async () => {
      const t = await tenant(ctx);
      const { d, dkim } = await published(t, 'alice.example');
      const ses = fakeSes();
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let entered!: () => void;
      const inSync = new Promise<void>((r) => (entered = r));
      const slow: SesIdentityApi = {
        ...ses.api,
        createEmailIdentity: async (input) => {
          entered();
          await gate;
          return ses.api.createEmailIdentity(input);
        },
      };
      const check = handleDomainCheck(
        checkDeps(fakeDns(dkim), { providerDomains: createSesProviderDomains(slow) }),
        { organisationId: t.orgId, domainId: d.id },
      );
      await inSync;
      let deleted = false;
      const del = t.api('DELETE', `/api/sending-domains/${d.id}`).then((r) => {
        deleted = true;
        return r;
      });
      await new Promise((r) => setTimeout(r, 200));
      expect(deleted).toBe(false);
      release();
      await check;
      expect((await del).statusCode).toBe(204);
      // The removal job, queued after the registration, finds and deletes it.
      await handleDomainRemove(
        { providerDomains: createSesProviderDomains(ses.api) },
        { domain: 'alice.example', selector: d.dkim.selector },
      );
      expect(ses.calls.at(-1)).toBe('delete:alice.example');
    });

    it('sets the MAIL FROM domain and shows its records, never gating sending (ADR-0032)', async () => {
      const t = await tenant(ctx);
      const { d, dkim } = await published(t, 'alice.example');
      const job = { organisationId: t.orgId, domainId: d.id };
      const ses = fakeSes();
      const records: Record<string, string[]> = { ...dkim };
      const providerDomains = createSesProviderDomains(ses.api, { region: 'eu-west-1' });
      const deps = checkDeps(fakeDns(records), { providerDomains });
      await handleDomainCheck(deps, job);
      expect(ses.calls).toContain('mail-from:bounce.alice.example');
      expect(await row(d.id)).toMatchObject({
        mail_from_domain: 'bounce.alice.example',
        mail_from_mx: 'feedback-smtp.eu-west-1.amazonses.com',
        mail_from_status: 'pending',
        mail_from_spf_found: false,
      });
      // Ready once SES verifies the identity, whatever the MAIL FROM records.
      ses.verify();
      expect(await handleDomainCheck(deps, job)).toMatchObject({ ready: true });
      const view = (await t.api('GET', `/api/sending-domains/${d.id}`)).json<SendingDomain>();
      expect(view.mailFrom).toEqual({
        domain: 'bounce.alice.example',
        status: 'pending',
        spfPublished: false,
      });
      expect(view.records.filter((r) => r.purpose.startsWith('mail_from'))).toEqual([
        {
          purpose: 'mail_from_mx',
          type: 'MX',
          name: 'bounce.alice.example',
          value: 'feedback-smtp.eu-west-1.amazonses.com',
          priority: 10,
          required: false,
          done: false,
        },
        {
          purpose: 'mail_from_spf',
          type: 'TXT',
          name: 'bounce.alice.example',
          value: 'v=spf1 include:amazonses.com ~all',
          required: false,
          done: false,
        },
      ]);
      expect(view.issues.map((i) => i.code)).toContain('MAIL_FROM_PENDING');
      // SES finds the MX: verified, and not set again. The TXT record is
      // Mailora's own lookup, so it is still missing, and the note stays.
      ses.mailFrom('SUCCESS', 'USE_DEFAULT_VALUE');
      const puts = () => ses.calls.filter((c) => c.startsWith('mail-from')).length;
      const before = puts();
      await handleDomainCheck(deps, job);
      expect(puts()).toBe(before);
      expect(await row(d.id)).toMatchObject({
        mail_from_status: 'verified',
        mail_from_spf_found: false,
      });
      let now = (await t.api('GET', `/api/sending-domains/${d.id}`)).json<SendingDomain>();
      expect(now.records.find((r) => r.purpose === 'mail_from_mx')?.done).toBe(true);
      expect(now.records.find((r) => r.purpose === 'mail_from_spf')?.done).toBe(false);
      expect(now.issues.map((i) => i.code)).toContain('MAIL_FROM_PENDING');
      // A record that does not allow SES does not count; one that does, does.
      records['bounce.alice.example'] = ['v=spf1 include:_spf.example.net ~all'];
      await handleDomainCheck(deps, job);
      expect((await row(d.id)).mail_from_spf_found).toBe(false);
      records['bounce.alice.example'] = ['v=spf1 include:amazonses.com ~all'];
      await handleDomainCheck(deps, job);
      now = (await t.api('GET', `/api/sending-domains/${d.id}`)).json<SendingDomain>();
      expect(now.mailFrom?.spfPublished).toBe(true);
      expect(now.records.find((r) => r.purpose === 'mail_from_spf')?.done).toBe(true);
      expect(now.issues.map((i) => i.code)).not.toContain('MAIL_FROM_PENDING');
      // A failed lookup keeps what was found.
      await handleDomainCheck(
        checkDeps(fakeDns(records, ['bounce.alice.example']), { providerDomains }),
        job,
      );
      expect((await row(d.id)).mail_from_spf_found).toBe(true);
      // SES gave up looking: set again, so it looks again.
      ses.mailFrom('FAILED', 'USE_DEFAULT_VALUE');
      await handleDomainCheck(deps, job);
      expect(puts()).toBe(before + 1);
      expect((await row(d.id)).mail_from_status).toBe('pending');
      // Someone set SES to refuse mail while the MX is missing: set back.
      ses.mailFrom('SUCCESS', 'REJECT_MESSAGE');
      await handleDomainCheck(deps, job);
      expect(puts()).toBe(before + 2);
      expect(ses.behaviour()).toBe('USE_DEFAULT_VALUE');
    });

    it('keeps the stored MAIL FROM state when SES refuses, logs the error name, and sends on', async () => {
      const t = await tenant(ctx);
      const { d, dkim } = await published(t, 'alice.example');
      const job = { organisationId: t.orgId, domainId: d.id };
      const ses = fakeSes();
      const deps = checkDeps(fakeDns(dkim), {
        providerDomains: createSesProviderDomains(ses.api, { region: 'eu-west-1' }),
      });
      await handleDomainCheck(deps, job);
      ses.verify();
      ses.mailFrom('SUCCESS', 'USE_DEFAULT_VALUE');
      await handleDomainCheck(deps, job);
      expect((await row(d.id)).mail_from_status).toBe('verified');
      // SES gives up, and setting it again is refused (a missing permission).
      ses.mailFrom('FAILED', 'USE_DEFAULT_VALUE');
      ses.failMailFrom('AccessDeniedException');
      const outcome = await handleDomainCheck(deps, job);
      expect(outcome).toMatchObject({ ready: true, mailFromError: 'AccessDeniedException' });
      expect(await row(d.id)).toMatchObject({
        mail_from_status: 'verified',
        mail_from_domain: 'bounce.alice.example',
        provider_status: 'verified',
        provider_detail: null,
      });
    });

    it('skips MAIL FROM for a domain too long for the label', async () => {
      const ses = fakeSes({
        verifiedForSending: true,
        dkimStatus: 'SUCCESS',
        signingOrigin: 'EXTERNAL',
        tokens: ['mailora-1'],
        mailFromDomain: null,
        mailFromStatus: null,
        mailFromBehavior: null,
      });
      const long = `${'a'.repeat(60)}.${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(60)}.example`;
      const result = await createSesProviderDomains(ses.api, { region: 'eu-west-1' }).sync({
        domain: long,
        selector: 'mailora-1',
        privateKeyPem: 'unused',
      });
      expect(result).toMatchObject({ status: 'verified', mailFrom: null });
      expect(ses.calls.some((c) => c.startsWith('mail-from'))).toBe(false);
    });

    it('has no MAIL FROM with an SMTP relay', async () => {
      const t = await tenant(ctx);
      const { d, dkim } = await published(t, 'alice.example');
      // Left over from a time with SES: cleared.
      await ctx.owner.query(
        `update sending_domains set mail_from_domain = 'bounce.alice.example', mail_from_mx = 'x', mail_from_status = 'verified', mail_from_spf_found = true where id = $1`,
        [d.id],
      );
      await handleDomainCheck(checkDeps(fakeDns(dkim)), {
        organisationId: t.orgId,
        domainId: d.id,
      });
      expect(await row(d.id)).toMatchObject({
        mail_from_domain: null,
        mail_from_status: null,
        mail_from_spf_found: null,
      });
      const view = (await t.api('GET', `/api/sending-domains/${d.id}`)).json<SendingDomain>();
      expect(view.mailFrom).toBeNull();
      expect(view.records.some((r) => r.purpose.startsWith('mail_from'))).toBe(false);
    });

    it('never takes over or removes an identity it did not create', async () => {
      const t = await tenant(ctx);
      const { d, dkim } = await published(t, 'alice.example');
      const ses = fakeSes({
        verifiedForSending: true,
        dkimStatus: 'SUCCESS',
        signingOrigin: 'AWS_SES',
        tokens: ['abc', 'def', 'ghi'],
        mailFromDomain: null,
        mailFromStatus: null,
        mailFromBehavior: null,
      });
      // With MAIL FROM switched on: it is never set on someone else's identity.
      const providerDomains = createSesProviderDomains(ses.api, { region: 'eu-west-1' });
      // Records left from a time the identity was Mailora's are no longer shown.
      await ctx.owner.query(
        `update sending_domains set mail_from_domain = 'bounce.alice.example', mail_from_mx = 'x', mail_from_status = 'verified' where id = $1`,
        [d.id],
      );
      const outcome = await handleDomainCheck(checkDeps(fakeDns(dkim), { providerDomains }), {
        organisationId: t.orgId,
        domainId: d.id,
      });
      expect(outcome).toMatchObject({ ready: false, dkim: 'verified' });
      expect(await row(d.id)).toMatchObject({
        provider_status: 'failed',
        provider_detail: 'domain_in_use',
      });
      await handleDomainRemove(
        { providerDomains },
        { domain: 'alice.example', selector: d.dkim.selector },
      );
      expect(
        ses.calls.some(
          (c) => c.startsWith('create') || c.startsWith('delete') || c.startsWith('mail-from'),
        ),
      ).toBe(false);
      expect((await row(d.id)).mail_from_domain).toBeNull();
    });

    it('treats refusals as failures and outages as pending, keeping a known answer', async () => {
      const t = await tenant(ctx);
      const { d, dkim } = await published(t, 'alice.example');
      const job = { organisationId: t.orgId, domainId: d.id };
      const failing = (name: string): SesIdentityApi => ({
        getEmailIdentity: async () => {
          throw Object.assign(new Error('nope'), { name });
        },
        createEmailIdentity: async () => {
          throw new Error('unused');
        },
        deleteEmailIdentity: async () => {},
        putDkimSigningAttributes: async () => {},
        putMailFromAttributes: async () => {},
      });
      await handleDomainCheck(
        checkDeps(fakeDns(dkim), {
          providerDomains: createSesProviderDomains(failing('TooManyRequestsException')),
        }),
        job,
      );
      expect(await row(d.id)).toMatchObject({
        provider_status: 'pending',
        provider_detail: 'provider_error',
      });
      await handleDomainCheck(
        checkDeps(fakeDns(dkim), {
          providerDomains: createSesProviderDomains(failing('AccessDeniedException')),
        }),
        job,
      );
      expect(await row(d.id)).toMatchObject({
        provider_status: 'failed',
        provider_detail: 'provider_refused',
      });
      // An outage after that keeps the last known answer.
      await handleDomainCheck(
        checkDeps(fakeDns(dkim), {
          providerDomains: createSesProviderDomains(failing('TooManyRequestsException')),
        }),
        job,
      );
      expect(await row(d.id)).toMatchObject({
        provider_status: 'failed',
        provider_detail: 'provider_refused',
      });
    });
  });
});
