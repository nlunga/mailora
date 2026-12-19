import { describe, expect, it } from 'vitest';
import { checkDkim, checkDmarc, checkDomainDns, checkSpf, type TxtResolver } from './dns-check.js';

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
