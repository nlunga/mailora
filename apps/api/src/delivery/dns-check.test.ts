import { describe, expect, it } from 'vitest';
import {
  checkDkim,
  checkDmarc,
  checkDomainDns,
  checkMailFromSpf,
  checkSpf,
  type TxtResolver,
} from './dns-check.js';

/** TXT answers by name; `error` names fail like a timeout. */
function fakeDns(zone: Record<string, string[] | 'error'>): TxtResolver & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    async resolveTxt(name) {
      asked.push(name);
      const answer = zone[name];
      if (answer === 'error') throw Object.assign(new Error('timeout'), { code: 'ETIMEOUT' });
      if (!answer) throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
      // Long records arrive split into 255-byte strings.
      return answer.map((r) => r.match(/.{1,255}/g) ?? ['']);
    },
  };
}

const KEY = 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA' + 'x'.repeat(300);

describe('DKIM check', () => {
  it('verifies the published key, joining split strings and ignoring spaces', async () => {
    const dns = fakeDns({ 'sel._domainkey.example.com': [`v=DKIM1; k=rsa; p=${KEY}`] });
    expect(await checkDkim(dns, 'example.com', 'sel', KEY)).toBe('verified');
    const spaced = fakeDns({
      'sel._domainkey.example.com': [`v=DKIM1; k=rsa; p=${KEY.slice(0, 50)} ${KEY.slice(50)}`],
    });
    expect(await checkDkim(spaced, 'example.com', 'sel', KEY)).toBe('verified');
  });

  it('tells a missing record, another key and a failed lookup apart', async () => {
    expect(await checkDkim(fakeDns({}), 'example.com', 'sel', KEY)).toBe('not_found');
    const other = fakeDns({ 'sel._domainkey.example.com': ['v=DKIM1; k=rsa; p=OTHER'] });
    expect(await checkDkim(other, 'example.com', 'sel', KEY)).toBe('mismatch');
    const revoked = fakeDns({ 'sel._domainkey.example.com': ['v=DKIM1; p='] });
    expect(await checkDkim(revoked, 'example.com', 'sel', KEY)).toBe('mismatch');
    const down = fakeDns({ 'sel._domainkey.example.com': 'error' });
    expect(await checkDkim(down, 'example.com', 'sel', KEY)).toBe('error');
  });
});

describe('SPF check', () => {
  it('accepts one valid record and finds a required include through nested includes', async () => {
    const dns = fakeDns({
      'example.com': ['google-site-verification=abc', 'v=spf1 include:_spf.example.net -all'],
      '_spf.example.net': ['v=spf1 include:amazonses.com ip4:192.0.2.0/24 ~all'],
      'amazonses.com': ['v=spf1 ip4:199.255.192.0/22 -all'],
    });
    expect(await checkSpf(dns, 'example.com', 'amazonses.com')).toEqual({
      status: 'ok',
      detail: null,
      lookups: 2,
    });
    expect(await checkSpf(dns, 'example.com', 'mailgun.org')).toMatchObject({
      status: 'not_included',
    });
  });

  it('reports missing, duplicate, permissive and over-limit records', async () => {
    expect((await checkSpf(fakeDns({}), 'example.com')).status).toBe('missing');
    expect(
      await checkSpf(fakeDns({ 'example.com': ['v=spf1 -all', 'v=spf1 a -all'] }), 'example.com'),
    ).toMatchObject({ status: 'invalid', detail: 'multiple_records' });
    expect(
      await checkSpf(fakeDns({ 'example.com': ['v=spf1 a +all'] }), 'example.com'),
    ).toMatchObject({ status: 'invalid', detail: 'allows_everyone' });
    const many = Array.from({ length: 11 }, (_, i) => `include:s${i}.example.net`).join(' ');
    expect(
      await checkSpf(fakeDns({ 'example.com': [`v=spf1 ${many} -all`] }), 'example.com'),
    ).toMatchObject({ status: 'invalid', detail: 'too_many_lookups' });
    expect((await checkSpf(fakeDns({ 'example.com': 'error' }), 'example.com')).status).toBe(
      'error',
    );
  });

  it('counts lookups inside includes, and never follows more than 10', async () => {
    const zone: Record<string, string[]> = { 'example.com': ['v=spf1 include:loop.example -all'] };
    // A self-including record must not make the check run forever.
    zone['loop.example'] = ['v=spf1 include:loop.example a mx -all'];
    const dns = fakeDns(zone);
    expect(await checkSpf(dns, 'example.com')).toMatchObject({
      status: 'invalid',
      detail: 'too_many_lookups',
    });
    expect(dns.asked.length).toBeLessThanOrEqual(11);
  });

  it('follows includes past five levels, as receivers do (AUD-177)', async () => {
    const zone: Record<string, string[]> = { 'example.com': ['v=spf1 include:l1.example -all'] };
    for (let i = 1; i < 8; i += 1)
      zone[`l${i}.example`] = [`v=spf1 include:l${i + 1}.example -all`];
    zone['l8.example'] = ['v=spf1 include:mailora.example a mx -all'];
    // Eight levels deep and 11 lookups: over the limit, where depth 5 used to stop counting.
    expect(await checkSpf(fakeDns(zone), 'example.com')).toMatchObject({
      status: 'invalid',
      detail: 'too_many_lookups',
    });
    zone['l8.example'] = ['v=spf1 include:mailora.example -all'];
    expect(await checkSpf(fakeDns(zone), 'example.com', 'mailora.example')).toEqual({
      status: 'ok',
      detail: null,
      lookups: 9,
    });
  });

  it('ignores a redirect beside an `all`, and follows one without (AUD-177)', async () => {
    const zone = {
      'example.com': ['v=spf1 include:a.example ~all redirect=other.example'],
      'a.example': ['v=spf1 -all'],
      'other.example': ['v=spf1 include:mailora.example -all'],
    };
    expect(await checkSpf(fakeDns(zone), 'example.com', 'mailora.example')).toEqual({
      status: 'not_included',
      detail: null,
      lookups: 1,
    });
    zone['example.com'] = ['v=spf1 include:a.example redirect=other.example'];
    expect(await checkSpf(fakeDns(zone), 'example.com', 'mailora.example')).toEqual({
      status: 'ok',
      detail: null,
      lookups: 3,
    });
  });
});

describe('DMARC check', () => {
  it('reads the policy at the domain or a parent', async () => {
    const dns = fakeDns({
      '_dmarc.example.com': ['v=DMARC1; p=quarantine; rua=mailto:d@example.com'],
    });
    expect(await checkDmarc(dns, 'news.example.com')).toEqual({
      status: 'quarantine',
      detail: null,
    });
    expect(
      await checkDmarc(fakeDns({ '_dmarc.example.com': ['v=DMARC1; p=none'] }), 'example.com'),
    ).toEqual({ status: 'none', detail: null });
  });

  it('applies a parent’s subdomain policy and flags strict DKIM alignment (AUD-178)', async () => {
    const dns = fakeDns({ '_dmarc.example.com': ['v=DMARC1; p=reject; sp=none; adkim=s'] });
    // For a subdomain the parent's sp= applies; at the domain itself, p=.
    expect(await checkDmarc(dns, 'news.example.com')).toEqual({
      status: 'none',
      detail: 'strict_alignment',
    });
    expect(await checkDmarc(dns, 'example.com')).toEqual({
      status: 'reject',
      detail: 'strict_alignment',
    });
    // An invalid sp= falls back to p=.
    expect(
      await checkDmarc(
        fakeDns({ '_dmarc.example.com': ['v=DMARC1; p=quarantine; sp=bogus'] }),
        'news.example.com',
      ),
    ).toEqual({ status: 'quarantine', detail: null });
  });

  it('reports missing, invalid and duplicate records, and lookup failures', async () => {
    expect((await checkDmarc(fakeDns({}), 'example.com')).status).toBe('missing');
    expect(
      await checkDmarc(fakeDns({ '_dmarc.example.com': ['v=DMARC1; p=maybe'] }), 'example.com'),
    ).toEqual({ status: 'invalid', detail: 'syntax' });
    expect(
      await checkDmarc(
        fakeDns({ '_dmarc.example.com': ['v=DMARC1; p=none', 'v=DMARC1; p=reject'] }),
        'example.com',
      ),
    ).toEqual({ status: 'invalid', detail: 'multiple_records' });
    expect(
      (await checkDmarc(fakeDns({ '_dmarc.example.com': 'error' }), 'example.com')).status,
    ).toBe('error');
  });

  it('checks all three together', async () => {
    const dns = fakeDns({
      'sel._domainkey.example.com': [`v=DKIM1; p=${KEY}`],
      'example.com': ['v=spf1 -all'],
    });
    expect(
      await checkDomainDns(dns, { domain: 'example.com', dkimSelector: 'sel', dkimPublicKey: KEY }),
    ).toEqual({
      dkim: 'verified',
      spf: { status: 'ok', detail: null, lookups: 0 },
      dmarc: { status: 'missing', detail: null },
    });
  });
});

describe('MAIL FROM SPF check (ADR-0032)', () => {
  const name = 'bounce.example.com';
  it('finds an SPF record that allows SES, whatever its case and other terms', async () => {
    for (const record of [
      'v=spf1 include:amazonses.com ~all',
      'V=SPF1 ip4:192.0.2.1 +include:AmazonSES.com -all',
    ]) {
      expect(await checkMailFromSpf(fakeDns({ [name]: ['other', record] }), name)).toBe(true);
    }
  });
  it('does not count other records, or SES named outside an SPF record', async () => {
    for (const record of [
      'v=spf1 include:_spf.example.net ~all',
      'include:amazonses.com',
      'v=spf1 include:amazonses.com.evil.example ~all',
      'v=spf1 -include:amazonses.com ~all',
    ]) {
      expect(await checkMailFromSpf(fakeDns({ [name]: [record] }), name)).toBe(false);
    }
    expect(await checkMailFromSpf(fakeDns({}), name)).toBe(false);
  });
  it('is unknown when the lookup fails', async () => {
    expect(await checkMailFromSpf(fakeDns({ [name]: 'error' }), name)).toBeNull();
  });
});
