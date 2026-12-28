/** DKIM key rotation per sending domain (ADR-0035): API, checks, switch and provider. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Dkim from '../src/delivery/dkim.js';

// Counts key generations, calling the real generator (AUD-591).
const generated = vi.hoisted(() => ({ count: 0 }));
vi.mock('../src/delivery/dkim.js', async (original) => {
  const real = await original<typeof Dkim>();
  return {
    ...real,
    generateDkimKey: async () => {
      generated.count += 1;
      return real.generateDkimKey();
    },
  };
});
import type { SendingDomain } from '@mailora/shared';
import { dkimKeyContext, dkimRecordName, dkimRecordValue } from '../src/delivery/dkim.js';
import type { TxtResolver } from '../src/delivery/dns-check.js';
import {
  ROTATION_GRACE_MS,
  createSesProviderDomains,
  relayProviderDomains,
  type ProviderDomains,
  type SesIdentity,
  type SesIdentityApi,
} from '../src/delivery/provider-domains.js';
import {
  handleDomainCheck,
  handleDomainRemove,
  type DomainCheckDeps,
} from '../src/jobs/domains.js';
import { testSecretBox } from './domain-fixtures.js';
import { createTestContext, resetDatabase, type TestContext } from './helpers.js';
import { memberWithRole, tenant, type Tenant } from './tenant-helpers.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx.close());
beforeEach(async () => resetDatabase(ctx.owner));

/** DNS answers from a mutable map of name → TXT strings. */
function fakeDns(records: Record<string, string[]>): TxtResolver {
  return {
    resolveTxt: async (name) => {
      const found = records[name];
      if (!found) throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
      return found.map((r) => [r]);
    },
  };
}

const deps = (
  resolver: TxtResolver,
  providerDomains: ProviderDomains = relayProviderDomains,
): DomainCheckDeps => ({
  db: ctx.database.db,
  resolver,
  providerDomains,
  secretBox: testSecretBox,
});

async function row(id: string) {
  return (await ctx.owner.query(`select * from sending_domains where id = $1`, [id])).rows[0];
}

async function auditActions(id: string) {
  const r = await ctx.owner.query<{ action: string }>(
    `select action from audit_logs where target_id = $1 order by id`,
    [id],
  );
  return r.rows.map((a) => a.action);
}

/** A domain added through the API with its record published and checked. */
async function verifiedDomain(t: Tenant, name: string, providerDomains?: ProviderDomains) {
  const res = await t.api('POST', '/api/sending-domains', { domain: name });
  expect(res.statusCode, res.body).toBe(201);
  const d = res.json<SendingDomain>();
  const stored = await row(d.id);
  const dns: Record<string, string[]> = {
    [dkimRecordName(stored.dkim_selector, name)]: [dkimRecordValue(stored.dkim_public_key)],
  };
  const job = { organisationId: t.orgId, domainId: d.id };
  await handleDomainCheck(deps(fakeDns(dns), providerDomains), job);
  return { d, dns, job };
}

/** Publish the rotation's next record in the fake DNS. */
async function publishNext(id: string, dns: Record<string, string[]>) {
  const r = await row(id);
  dns[dkimRecordName(r.dkim_next_selector, r.domain)] = [dkimRecordValue(r.dkim_next_public_key)];
  return r;
}

describe('DKIM key rotation (ADR-0035)', () => {
  it('adds a second key, switches once its record is found, and keeps the old one listed for removal', async () => {
    const t = await tenant(ctx);
    const { d, dns, job } = await verifiedDomain(t, 'alice.example');
    const before = await row(d.id);

    const started = await t.api('POST', `/api/sending-domains/${d.id}/dkim-rotation`);
    expect(started.statusCode, started.body).toBe(201);
    const view = started.json<SendingDomain>();
    expect(view.dkimRotation).toMatchObject({ status: 'unchecked' });
    expect(view.dkimRotation!.selector).not.toBe(before.dkim_selector);
    const next = view.records.find((r) => r.purpose === 'dkim_next')!;
    expect(next).toMatchObject({ required: true, done: false });
    expect(next.name).toBe(dkimRecordName(view.dkimRotation!.selector, 'alice.example'));
    expect(view.issues.map((i) => i.code)).toContain('DKIM_ROTATION_PENDING');
    // The current key still signs; the domain stays ready.
    expect(view.ready).toBe(true);
    const stored = await row(d.id);
    expect(stored.dkim_next_private_key_enc).not.toContain('PRIVATE KEY');
    expect(stored.dkim_selector).toBe(before.dkim_selector);

    // Not found yet: no switch, its status shown.
    expect(await handleDomainCheck(deps(fakeDns(dns)), job)).toMatchObject({ ready: true });
    expect((await row(d.id)).dkim_next_status).toBe('not_found');

    const pending = await publishNext(d.id, dns);
    expect(await handleDomainCheck(deps(fakeDns(dns)), job)).toMatchObject({
      ready: true,
      rotated: true,
      dkim: 'verified',
    });
    const after = await row(d.id);
    expect(after).toMatchObject({
      dkim_selector: pending.dkim_next_selector,
      dkim_public_key: pending.dkim_next_public_key,
      dkim_private_key_enc: pending.dkim_next_private_key_enc,
      dkim_status: 'verified',
      dkim_next_selector: null,
      dkim_next_private_key_enc: null,
      dkim_previous_selector: before.dkim_selector,
    });
    // The moved key still opens under the row's context.
    expect(testSecretBox.open(after.dkim_private_key_enc, dkimKeyContext(t.orgId, d.id))).toContain(
      'PRIVATE KEY',
    );

    const done = (await t.api('GET', `/api/sending-domains/${d.id}`)).json<SendingDomain>();
    expect(done.dkimRotation).toBeNull();
    expect(done.previousDkim).toMatchObject({
      selector: before.dkim_selector,
      recordName: dkimRecordName(before.dkim_selector, 'alice.example'),
    });
    const keep = done.issues.find((i) => i.code === 'DKIM_ROTATED')!;
    expect(keep.message).toContain('Keep the old record');
    expect(keep.message).toMatch(/until \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/);
    expect(keep.message).toContain('If the old key was exposed, remove it now');
    // One rotation at a time: not again within the week.
    const again = await t.api('POST', `/api/sending-domains/${d.id}/dkim-rotation`);
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ error: { code: 'DKIM_ROTATED_RECENTLY' } });
    expect(done.records.map((r) => r.purpose)).not.toContain('dkim_next');
    expect(await auditActions(d.id)).toEqual(
      expect.arrayContaining([
        'sending_domain.dkim_rotation_started',
        'sending_domain.dkim_rotated',
      ]),
    );

    // A week on, the old record can go; after 30 days it is no longer mentioned.
    await ctx.owner.query(
      `update sending_domains set dkim_rotated_at = now() - interval '8 days' where id = $1`,
      [d.id],
    );
    const week = (await t.api('GET', `/api/sending-domains/${d.id}`)).json<SendingDomain>();
    expect(week.issues.find((i) => i.code === 'DKIM_ROTATED')!.message).toContain('can now remove');
    await ctx.owner.query(
      `update sending_domains set dkim_rotated_at = now() - interval '31 days' where id = $1`,
      [d.id],
    );
    const month = (await t.api('GET', `/api/sending-domains/${d.id}`)).json<SendingDomain>();
    expect(month.previousDkim).toBeNull();
    expect(month.issues.map((i) => i.code)).not.toContain('DKIM_ROTATED');
    expect((await t.api('POST', `/api/sending-domains/${d.id}/dkim-rotation`)).statusCode).toBe(
      201,
    );
  });

  it('refuses to start twice or on an unverified domain, cancels, and is for managers of this organisation only', async () => {
    const member = await memberWithRole(ctx, 'campaign_manager');
    const t = member.owner;
    const { d } = await verifiedDomain(t, 'alice.example');
    // The spy counts: an owner's new domain generates one key.
    const counted = generated.count;
    const fresh = (
      await t.api('POST', '/api/sending-domains', { domain: 'new.example' })
    ).json<SendingDomain>();
    expect(generated.count).toBe(counted + 1);
    expect(
      (await t.api('POST', `/api/sending-domains/${fresh.id}/dkim-rotation`)).json(),
    ).toMatchObject({
      error: { code: 'DKIM_NOT_VERIFIED' },
    });

    const before = generated.count;
    expect(
      (await member.api('POST', `/api/sending-domains/${d.id}/dkim-rotation`)).statusCode,
    ).toBe(403);
    // Nor when adding a domain: no key is generated for a member who may not.
    expect(
      (await member.api('POST', '/api/sending-domains', { domain: 'x.example' })).statusCode,
    ).toBe(403);
    expect(generated.count).toBe(before);
    const other = await tenant(ctx, 'Mallory');
    expect((await other.api('POST', `/api/sending-domains/${d.id}/dkim-rotation`)).statusCode).toBe(
      404,
    );
    expect(
      (await other.api('DELETE', `/api/sending-domains/${d.id}/dkim-rotation`)).statusCode,
    ).toBe(404);

    expect((await t.api('POST', `/api/sending-domains/${d.id}/dkim-rotation`)).statusCode).toBe(
      201,
    );
    const twice = await t.api('POST', `/api/sending-domains/${d.id}/dkim-rotation`);
    expect(twice.statusCode).toBe(409);
    expect(twice.json()).toMatchObject({ error: { code: 'DKIM_ROTATION_IN_PROGRESS' } });

    const cancelled = await t.api('DELETE', `/api/sending-domains/${d.id}/dkim-rotation`);
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    expect(cancelled.json<SendingDomain>().dkimRotation).toBeNull();
    expect((await row(d.id)).dkim_next_private_key_enc).toBeNull();
    expect(
      (await t.api('DELETE', `/api/sending-domains/${d.id}/dkim-rotation`)).json(),
    ).toMatchObject({
      error: { code: 'NO_DKIM_ROTATION' },
    });
    expect(await auditActions(d.id)).toEqual(
      expect.arrayContaining([
        'sending_domain.dkim_rotation_started',
        'sending_domain.dkim_rotation_cancelled',
      ]),
    );
  }, 20_000);

  it('leaves a rotation started or cancelled during a check as it is', async () => {
    const t = await tenant(ctx);
    const { d, dns, job } = await verifiedDomain(t, 'alice.example');
    await t.api('POST', `/api/sending-domains/${d.id}/dkim-rotation`);
    // DNS that cancels the rotation while the check looks things up.
    const cancelling: TxtResolver = {
      resolveTxt: async (name) => {
        if (name.startsWith('_dmarc.')) {
          await t.api('DELETE', `/api/sending-domains/${d.id}/dkim-rotation`);
        }
        return fakeDns(dns).resolveTxt(name);
      },
    };
    await handleDomainCheck(deps(cancelling), job);
    const r = await row(d.id);
    expect(r.dkim_next_selector).toBeNull();
    expect(r.dkim_next_status).toBeNull();
    expect(r.dkim_status).toBe('verified');
  });

  it('does not switch to a rotation started again during the check, and warns about a wrong new record', async () => {
    const t = await tenant(ctx);
    const { d, dns, job } = await verifiedDomain(t, 'alice.example');
    await t.api('POST', `/api/sending-domains/${d.id}/dkim-rotation`);
    const first = await publishNext(d.id, dns);
    const firstName = dkimRecordName(first.dkim_next_selector, 'alice.example');
    // While the check reads the published record, the rotation is replaced.
    const replacing: TxtResolver = {
      resolveTxt: async (name) => {
        const answer = await fakeDns(dns).resolveTxt(name);
        if (name === firstName) {
          await t.api('DELETE', `/api/sending-domains/${d.id}/dkim-rotation`);
          await t.api('POST', `/api/sending-domains/${d.id}/dkim-rotation`);
        }
        return answer;
      },
    };
    expect(await handleDomainCheck(deps(replacing), job)).not.toHaveProperty('rotated');
    const r = await row(d.id);
    expect(r.dkim_selector).toBe(first.dkim_selector);
    expect(r.dkim_next_selector).not.toBe(first.dkim_next_selector);
    expect(r.dkim_next_status).toBe('unchecked');

    // A record holding another key: a warning naming the new record.
    dns[dkimRecordName(r.dkim_next_selector, 'alice.example')] = ['v=DKIM1; k=rsa; p=WRONG'];
    await handleDomainCheck(deps(fakeDns(dns)), job);
    const view = (await t.api('GET', `/api/sending-domains/${d.id}`)).json<SendingDomain>();
    const issue = view.issues.find((i) => i.code === 'DKIM_ROTATION_PENDING')!;
    expect(issue.severity).toBe('warning');
    expect(issue.message).toContain('does not hold the new key');
  });

  it('removes the provider identity under every selector of a domain deleted mid-rotation', async () => {
    const t = await tenant(ctx);
    const { d } = await verifiedDomain(t, 'alice.example');
    await t.api('POST', `/api/sending-domains/${d.id}/dkim-rotation`);
    const r = await row(d.id);
    expect((await t.api('DELETE', `/api/sending-domains/${d.id}`)).statusCode).toBe(204);
    const jobs = await ctx.owner.query(
      `select data from pgboss.job where name = 'domains.remove' order by created_on desc limit 1`,
    );
    expect(jobs.rows[0].data).toEqual({
      domain: 'alice.example',
      selector: r.dkim_selector,
      otherSelectors: [r.dkim_next_selector],
    });
  });

  it('carries on with the switched domain when another check switched it meanwhile', async () => {
    const t = await tenant(ctx);
    const { d, dns, job } = await verifiedDomain(t, 'alice.example');
    await t.api('POST', `/api/sending-domains/${d.id}/dkim-rotation`);
    const pending = await publishNext(d.id, dns);
    const nextName = dkimRecordName(pending.dkim_next_selector, 'alice.example');
    const oldName = dkimRecordName(pending.dkim_selector, 'alice.example');
    let raced = false;
    const racing: TxtResolver = {
      resolveTxt: async (name) => {
        const answer = await fakeDns(dns).resolveTxt(name);
        if (name === nextName && !raced) {
          raced = true;
          // Another run switches the domain, and the old record goes.
          await handleDomainCheck(deps(fakeDns({ ...dns })), job);
          delete dns[oldName];
        }
        return answer;
      },
    };
    const outcome = await handleDomainCheck(deps(racing), job);
    expect(outcome).toMatchObject({ ready: true, dkim: 'verified' });
    expect(await row(d.id)).toMatchObject({
      dkim_selector: pending.dkim_next_selector,
      dkim_status: 'verified',
    });
  });

  it('asks to try again while a check holds the domain, rather than waiting', async () => {
    const t = await tenant(ctx);
    const { d } = await verifiedDomain(t, 'alice.example');
    const holder = await ctx.owner.connect();
    try {
      await holder.query('begin');
      await holder.query('select 1 from sending_domains where id = $1 for update', [d.id]);
      const res = await t.api('POST', `/api/sending-domains/${d.id}/dkim-rotation`);
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ error: { code: 'DOMAIN_BUSY' } });
    } finally {
      await holder.query('rollback');
      holder.release();
    }
    expect((await t.api('POST', `/api/sending-domains/${d.id}/dkim-rotation`)).statusCode).toBe(
      201,
    );
  }, 20_000);

  it('checks a domain hourly during the first week of a rotation', async () => {
    const t = await tenant(ctx);
    const { d } = await verifiedDomain(t, 'alice.example');
    const due = async () =>
      (await ctx.owner.query(`select domain_id from app_sending_domains_due(100)`)).rows.map(
        (r) => r.domain_id,
      );
    await ctx.owner.query(
      `update sending_domains set last_checked_at = now() - interval '55 minutes',
         created_at = now() - interval '30 days' where id = $1`,
      [d.id],
    );
    expect(await due()).not.toContain(d.id);
    await t.api('POST', `/api/sending-domains/${d.id}/dkim-rotation`);
    await ctx.owner.query(
      `update sending_domains set last_checked_at = now() - interval '55 minutes' where id = $1`,
      [d.id],
    );
    expect(await due()).toContain(d.id);
    await ctx.owner.query(
      `update sending_domains set dkim_rotation_requested_at = now() - interval '8 days' where id = $1`,
      [d.id],
    );
    expect(await due()).not.toContain(d.id);
  });

  describe('with Amazon SES', () => {
    function fakeSes() {
      const calls: string[] = [];
      let identity: SesIdentity | null = null;
      let putFails: string | null = null;
      const api: SesIdentityApi = {
        getEmailIdentity: async () => identity,
        createEmailIdentity: async (input) => {
          calls.push(`create:${input.selector}`);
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
        deleteEmailIdentity: async () => {
          calls.push('delete');
          identity = null;
        },
        // A key change: SES looks for the new record again, still sending.
        putDkimSigningAttributes: async (input) => {
          calls.push(`put:${input.selector}`);
          if (putFails) throw Object.assign(new Error('x'), { name: putFails });
          identity = { ...identity!, tokens: [input.selector], dkimStatus: 'PENDING' };
        },
        putMailFromAttributes: async () => {},
      };
      return {
        api,
        calls,
        identity: () => identity,
        verify: () => {
          identity = { ...identity!, verifiedForSending: true, dkimStatus: 'SUCCESS' };
        },
        failPut: (name: string | null) => {
          putFails = name;
        },
        tokens: (tokens: string[]) => {
          identity = { ...identity!, tokens };
        },
      };
    }

    it('gives SES the new key at the switch, keeps the domain in service while SES confirms it, and removes it under any selector', async () => {
      const t = await tenant(ctx);
      const ses = fakeSes();
      const provider = createSesProviderDomains(ses.api);
      const { d, dns, job } = await verifiedDomain(t, 'alice.example', provider);
      ses.verify();
      expect(await handleDomainCheck(deps(fakeDns(dns), provider), job)).toMatchObject({
        ready: true,
      });

      await t.api('POST', `/api/sending-domains/${d.id}/dkim-rotation`);
      const pending = await publishNext(d.id, dns);

      // SES refuses the new key: no switch, tried again at the next check.
      ses.failPut('TooManyRequestsException');
      expect(await handleDomainCheck(deps(fakeDns(dns), provider), job)).toMatchObject({
        ready: true,
        rotationError: 'TooManyRequestsException',
      });
      expect((await row(d.id)).dkim_next_selector).toBe(pending.dkim_next_selector);
      // Shown as found but not switched, and no longer cancellable.
      const stuck = (await t.api('GET', `/api/sending-domains/${d.id}`)).json<SendingDomain>();
      expect(stuck.issues.find((i) => i.code === 'DKIM_ROTATION_STUCK')?.severity).toBe('warning');
      expect(stuck.issues.map((i) => i.code)).not.toContain('DKIM_ROTATION_PENDING');
      const cancel = await t.api('DELETE', `/api/sending-domains/${d.id}/dkim-rotation`);
      expect(cancel.statusCode).toBe(409);
      expect(cancel.json()).toMatchObject({ error: { code: 'DKIM_ROTATION_SWITCHING' } });

      ses.failPut(null);
      expect(await handleDomainCheck(deps(fakeDns(dns), provider), job)).toMatchObject({
        ready: true,
        rotated: true,
      });
      expect(ses.calls.at(-1)).toBe(`put:${pending.dkim_next_selector}`);
      expect(ses.identity()).toMatchObject({
        tokens: [pending.dkim_next_selector],
        dkimStatus: 'PENDING',
      });
      expect((await row(d.id)).provider_status).toBe('verified');

      // Past the grace period, a still-pending SES takes the domain out of service.
      await ctx.owner.query(
        `update sending_domains set dkim_rotated_at = now() - make_interval(secs => $2) where id = $1`,
        [d.id, ROTATION_GRACE_MS / 1000 + 60],
      );
      expect(await handleDomainCheck(deps(fakeDns(dns), provider), job)).toMatchObject({
        ready: false,
      });
      ses.verify();
      expect(await handleDomainCheck(deps(fakeDns(dns), provider), job)).toMatchObject({
        ready: true,
      });

      // Removal finds the identity under the previous selector too.
      ses.tokens([pending.dkim_selector]);
      await handleDomainRemove(
        { providerDomains: provider },
        {
          domain: 'alice.example',
          selector: 'mailora-ffffffff',
          otherSelectors: [pending.dkim_selector],
        },
      );
      expect(ses.calls.at(-1)).toBe('delete');
    });

    it('finishes a switch SES took but the database did not record, without calling the domain taken', async () => {
      const t = await tenant(ctx);
      const ses = fakeSes();
      const provider = createSesProviderDomains(ses.api);
      const { d, dns, job } = await verifiedDomain(t, 'alice.example', provider);
      ses.verify();
      await t.api('POST', `/api/sending-domains/${d.id}/dkim-rotation`);
      const pending = await publishNext(d.id, dns);
      // SES already has the next key (the run stopped before recording it).
      ses.tokens([pending.dkim_next_selector]);
      const puts = ses.calls.filter((c) => c.startsWith('put')).length;

      expect(await handleDomainCheck(deps(fakeDns(dns), provider), job)).toMatchObject({
        ready: true,
        rotated: true,
      });
      // Nothing sent again, and the domain is not reported in use.
      expect(ses.calls.filter((c) => c.startsWith('put'))).toHaveLength(puts);
      const r = await row(d.id);
      expect(r).toMatchObject({
        dkim_selector: pending.dkim_next_selector,
        provider_status: 'verified',
      });
      expect(r.provider_detail).not.toBe('domain_in_use');
    });

    it('takes an identity already under the next selector as Mailora’s, and gives it back the key in use', async () => {
      const t = await tenant(ctx);
      const ses = fakeSes();
      const provider = createSesProviderDomains(ses.api);
      const { d, dns, job } = await verifiedDomain(t, 'alice.example', provider);
      ses.verify();
      await t.api('POST', `/api/sending-domains/${d.id}/dkim-rotation`);
      const r = await row(d.id);
      // SES has the next key, whose record is not published (a release rolled back).
      ses.tokens([r.dkim_next_selector]);
      await handleDomainCheck(deps(fakeDns(dns), provider), job);
      expect(ses.calls.at(-1)).toBe(`put:${r.dkim_selector}`);
      expect((await row(d.id)).provider_detail).not.toBe('domain_in_use');
    });

    it('never switches an identity that is not Mailora’s', async () => {
      const t = await tenant(ctx);
      const ses = fakeSes();
      const provider = createSesProviderDomains(ses.api);
      const { d, dns, job } = await verifiedDomain(t, 'alice.example', provider);
      await t.api('POST', `/api/sending-domains/${d.id}/dkim-rotation`);
      const pending = await publishNext(d.id, dns);
      ses.tokens(['someone-else']);
      expect(await handleDomainCheck(deps(fakeDns(dns), provider), job)).toMatchObject({
        rotationError: 'not_owned',
      });
      expect(ses.calls.filter((c) => c.startsWith('put'))).toEqual([]);
      expect((await row(d.id)).dkim_selector).toBe(pending.dkim_selector);
    });
  });
});
