import { describe, expect, it } from 'vitest';
import {
  coveringDomain,
  isDomainReady,
  normaliseDomain,
  sendingDomainCreateSchema,
} from './domains.js';

describe('normaliseDomain', () => {
  it('accepts registrable names, lower-cased, and IDNs as punycode', () => {
    expect(normaliseDomain(' Mail.Example.COM. ')).toBe('mail.example.com');
    expect(normaliseDomain('example.co.uk')).toBe('example.co.uk');
    expect(normaliseDomain('bücher.example')).toBe('xn--bcher-kva.example');
    expect(normaliseDomain('xn--bcher-kva.xn--p1ai')).toBe('xn--bcher-kva.xn--p1ai');
  });

  it('refuses addresses, URLs, IPs, single labels and private names', () => {
    for (const bad of [
      '',
      'example',
      'news@example.com',
      'https://example.com',
      'example.com/path',
      '192.168.1.10',
      'exa mple.com',
      '-bad.example.com',
      'bad-.example.com',
      'a'.repeat(64) + '.com',
      'printer.local',
      'localhost',
      'my.localhost',
      'router.home.arpa',
      'x.internal',
    ]) {
      expect(normaliseDomain(bad), bad).toBeNull();
    }
  });

  it('explains a bad domain in the schema', () => {
    const result = sendingDomainCreateSchema.safeParse({ domain: 'https://x.com' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toMatch(/without http/);
    expect(sendingDomainCreateSchema.parse({ domain: 'X.com' })).toEqual({ domain: 'x.com' });
  });
});

describe('coveringDomain and readiness', () => {
  const domains = [{ domain: 'example.com' }, { domain: 'news.example.com' }];

  it('matches the same domain or the closest parent, never a look-alike', () => {
    expect(coveringDomain('example.com', domains)?.domain).toBe('example.com');
    expect(coveringDomain('Mail.Example.com', domains)?.domain).toBe('example.com');
    expect(coveringDomain('a.news.example.com', domains)?.domain).toBe('news.example.com');
    expect(coveringDomain('badexample.com', domains)).toBeNull();
    expect(coveringDomain('example.com.evil.net', domains)).toBeNull();
  });

  it('is ready only with DKIM found and the provider satisfied', () => {
    expect(isDomainReady({ dkimStatus: 'verified', providerStatus: 'not_applicable' })).toBe(true);
    expect(isDomainReady({ dkimStatus: 'verified', providerStatus: 'verified' })).toBe(true);
    expect(isDomainReady({ dkimStatus: 'verified', providerStatus: 'pending' })).toBe(false);
    expect(isDomainReady({ dkimStatus: 'mismatch', providerStatus: 'not_applicable' })).toBe(false);
  });
});
