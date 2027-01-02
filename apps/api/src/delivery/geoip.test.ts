import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import {
  GEOIP_LIMITS,
  ipv4ToNumber,
  ipv6ToBigInt,
  loadCountryDatabase,
  parseCountryCsv,
} from './geoip.js';

const CSV = [
  '1.0.0.0,1.0.0.255,AU',
  '"1.0.1.0","1.0.3.255","CN"',
  '5.0.0.0,5.255.255.255,ZZ',
  '9.9.9.0,9.9.9.255,us',
  '10.0.0.0,9.0.0.0,DE',
  'not,a,range',
  '255.255.255.0,255.255.255.255,ZA',
  '2001:db8::,2001:db8::ffff,FR',
  '2001:db8:0:0:0:0:1:0,2001:db8::1:ffff,NL',
  '2c0f:f000::,2c0f:ffff:ffff:ffff:ffff:ffff:ffff:ffff,ZA',
  'ffff:ffff:ffff:ffff::,ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff,JP',
  '',
].join('\r\n');

describe('country lookup (ADR-0033)', () => {
  const lookup = parseCountryCsv(CSV);

  it('finds IPv4 ranges at their edges, and nothing between them', () => {
    expect(lookup.country('1.0.0.0')).toBe('AU');
    expect(lookup.country('1.0.0.255')).toBe('AU');
    expect(lookup.country('1.0.2.9')).toBe('CN');
    expect(lookup.country('1.0.4.0')).toBeNull();
    expect(lookup.country('0.255.255.255')).toBeNull();
    expect(lookup.country('255.255.255.255')).toBe('ZA');
    expect(lookup.country('9.9.9.9')).toBe('US');
  });

  it('skips unknown (ZZ), reversed and malformed ranges', () => {
    expect(lookup.country('5.1.1.1')).toBeNull();
    expect(lookup.country('9.5.0.0')).toBeNull();
    expect(lookup.size).toBe(8);
  });

  it('finds IPv6 ranges, compressed or not, and IPv4 seen as mapped IPv6', () => {
    expect(lookup.country('2001:db8::1')).toBe('FR');
    expect(lookup.country('2001:0db8:0000:0000:0000:0000:0000:ffff')).toBe('FR');
    expect(lookup.country('2001:db8::1:5')).toBe('NL');
    expect(lookup.country('2001:db8::2:0')).toBeNull();
    expect(lookup.country('2c0f:f8a0::1')).toBe('ZA');
    expect(lookup.country('ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff')).toBe('JP');
    expect(lookup.country('::ffff:1.0.0.7')).toBe('AU');
    expect(lookup.country('::1')).toBeNull();
  });

  it('gives the same answers whatever the order of the lines', () => {
    const reversed = parseCountryCsv(CSV.split('\r\n').reverse().join('\n'));
    for (const ip of [
      '1.0.0.0',
      '1.0.2.9',
      '1.0.4.0',
      '255.255.255.255',
      '2001:db8::1:5',
      '2c0f:f8a0::1',
    ]) {
      expect(reversed.country(ip)).toBe(lookup.country(ip));
    }
    expect(reversed.size).toBe(lookup.size);
  });

  it('answers null for anything that is not an address', () => {
    for (const ip of ['', 'localhost', '1.2.3', '1.2.3.4.5', '2001:db8:::1', 'a'.repeat(5000)]) {
      expect(lookup.country(ip)).toBeNull();
    }
  });

  it('parses addresses exactly', () => {
    expect(ipv4ToNumber('255.255.255.255')).toBe(0xffffffff);
    expect(ipv4ToNumber('1.2.3.4')).toBe(0x01020304);
    expect(ipv6ToBigInt('::')).toBe(0n);
    expect(ipv6ToBigInt('1::')).toBe(1n << 112n);
    expect(ipv6ToBigInt('::1.2.3.4')).toBe(0x01020304n);
    expect(ipv6ToBigInt('fe80::1%eth0')).toBe((0xfe80n << 112n) | 1n);
    expect(ipv6ToBigInt('1.2.3.4')).toBeNull();
  });

  it('refuses a file that is not the country file, or overlaps, or is too large', () => {
    // DB-IP's city file: the continent comes third.
    expect(() => parseCountryCsv('1.0.0.0,1.0.0.255,OC,AU,Queensland,Brisbane')).toThrow(
      /6 columns, not 3/,
    );
    expect(() => parseCountryCsv('1.0.0.0,1.0.0.255')).toThrow(/2 columns/);
    expect(() => parseCountryCsv(`1.0.0.0,1.0.0.255,AU${' '.repeat(200)}`)).toThrow(/too long/);
    expect(() => parseCountryCsv('10.0.0.0,10.255.255.255,US\n10.1.0.0,10.1.0.255,CA')).toThrow(
      /overlapping IPv4/,
    );
    expect(() =>
      parseCountryCsv('2001:db8::,2001:db8::ff,FR\n2001:db8::ff,2001:db8::1ff,NL'),
    ).toThrow(/overlapping IPv6/);
    // Touching ranges are fine.
    expect(parseCountryCsv('1.0.0.0,1.0.0.255,AU\n1.0.1.0,1.0.1.255,CN').size).toBe(2);
    const many = Array.from(
      { length: GEOIP_LIMITS.ranges + 1 },
      (_, i) =>
        `${(i >>> 16) & 255}.${(i >>> 8) & 255}.${i & 255}.0,${(i >>> 16) & 255}.${(i >>> 8) & 255}.${i & 255}.255,ZA`,
    ).join('\n');
    expect(() => parseCountryCsv(many)).toThrow(/too many ranges/);
    // 1.5 million lines: over the usual 5 seconds on a small server.
  }, 30_000);

  describe('from a file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mailora-geoip-'));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    it('reads plain and gzipped CSV', async () => {
      writeFileSync(join(dir, 'c.csv'), CSV);
      writeFileSync(join(dir, 'c.csv.gz'), gzipSync(CSV));
      for (const name of ['c.csv', 'c.csv.gz']) {
        const db = await loadCountryDatabase(join(dir, name));
        expect(db.size).toBe(8);
        expect(db.country('2001:db8::1:5')).toBe('NL');
      }
    });

    it('refuses a missing, empty or corrupt file', async () => {
      await expect(loadCountryDatabase(join(dir, 'missing.csv'))).rejects.toThrow();
      writeFileSync(join(dir, 'empty.csv'), 'start,end,country\n');
      await expect(loadCountryDatabase(join(dir, 'empty.csv'))).rejects.toThrow(/no ranges/);
      writeFileSync(join(dir, 'bad.csv.gz'), 'not gzip');
      await expect(loadCountryDatabase(join(dir, 'bad.csv.gz'))).rejects.toThrow();
      // Cut short, as an interrupted download is.
      const whole = gzipSync(CSV);
      writeFileSync(join(dir, 'cut.csv.gz'), whole.subarray(0, whole.length - 12));
      await expect(loadCountryDatabase(join(dir, 'cut.csv.gz'))).rejects.toThrow();
      writeFileSync(join(dir, 'city.csv'), '1.0.0.0,1.0.0.255,OC,AU,Queensland,Brisbane\n');
      await expect(loadCountryDatabase(join(dir, 'city.csv'))).rejects.toThrow(/not 3/);
    });
  });
});
