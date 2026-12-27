/**
 * Country lookup from the DB-IP "IP to Country Lite" database (ADR-0033),
 * held in memory. Licensed CC BY 4.0: wherever countries are shown, the
 * attribution "IP geolocation by DB-IP" links to https://db-ip.com.
 *
 * Only the two-letter country is ever kept: the IP address is looked up when
 * an open or click arrives and then dropped, as before (ADR-0012).
 *
 * The file is DB-IP's CSV (`start,end,country` per line, IPv4 and IPv6
 * ranges), plain or gzipped. Ranges are kept in typed arrays and found by
 * binary search.
 */
import { createReadStream } from 'node:fs';
import { isIPv4, isIPv6 } from 'node:net';
import { createInterface } from 'node:readline';
import { createGunzip } from 'node:zlib';

export interface CountryLookup {
  /** The ISO 3166-1 alpha-2 country of an address, or null when unknown. */
  country(ip: string): string | null;
  /** Ranges loaded (for the start-up log). */
  readonly size: number;
}

/**
 * Limits well above DB-IP's country file (about 711 000 ranges in 2026), so a
 * wrong or damaged file fails at start-up instead of filling the API's heap.
 */
export const GEOIP_LIMITS = { ranges: 1_500_000, lines: 5_000_000, lineLength: 200 };

/** Why a file was refused; the message names no address from it. */
export class CountryDatabaseError extends Error {
  override name = 'CountryDatabaseError';
}

const COUNTRY = /^[A-Z]{2}$/;

const encode = (cc: string) => (cc.charCodeAt(0) - 65) * 26 + (cc.charCodeAt(1) - 65);
const decode = (n: number) => String.fromCharCode(65 + Math.floor(n / 26), 65 + (n % 26));

/** An IPv4 address as an unsigned 32-bit number, or null. */
export function ipv4ToNumber(ip: string): number | null {
  if (!isIPv4(ip)) return null;
  const p = ip.split('.').map(Number);
  return ((p[0]! << 24) | (p[1]! << 16) | (p[2]! << 8) | p[3]!) >>> 0;
}

/** An IPv6 address as a 128-bit bigint, or null. Accepts `::` and a trailing IPv4 part. */
export function ipv6ToBigInt(ip: string): bigint | null {
  if (!isIPv6(ip)) return null;
  let text = ip.toLowerCase();
  const zone = text.indexOf('%');
  if (zone >= 0) text = text.slice(0, zone);
  const groups: number[] = [];
  const parse = (part: string): number[] | null => {
    if (part === '') return [];
    const out: number[] = [];
    const pieces = part.split(':');
    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i]!;
      if (piece.includes('.')) {
        if (i !== pieces.length - 1) return null;
        const v4 = ipv4ToNumber(piece);
        if (v4 === null) return null;
        out.push(v4 >>> 16, v4 & 0xffff);
      } else {
        out.push(parseInt(piece, 16));
      }
    }
    return out;
  };
  const halves = text.split('::');
  const head = parse(halves[0]!);
  const tail = halves.length > 1 ? parse(halves[1]!) : [];
  if (!head || !tail) return null;
  const fill = 8 - head.length - tail.length;
  if (halves.length > 1 ? fill < 0 : fill !== 0) return null;
  groups.push(...head, ...new Array<number>(fill).fill(0), ...tail);
  let value = 0n;
  for (const g of groups) value = (value << 16n) | BigInt(g);
  return value;
}

const MAPPED_V4 = 0xffff00000000n;

/** Indexes that put `less`-ordered entries in order, or null when already in order. */
function order(n: number, less: (a: number, b: number) => boolean): Uint32Array | null {
  let sorted = true;
  for (let i = 1; i < n && sorted; i++) if (less(i, i - 1)) sorted = false;
  if (sorted) return null;
  const idx = Array.from({ length: n }, (_, i) => i);
  idx.sort((a, b) => (less(a, b) ? -1 : less(b, a) ? 1 : 0));
  return Uint32Array.from(idx);
}

const LOW64 = 0xffffffffffffffffn;

/**
 * Collects ranges in flat arrays (DB-IP's file has about 600 000 of them, so a
 * small array per range would need several times the memory while loading).
 */
class Builder {
  private s4: number[] = [];
  private e4: number[] = [];
  private c4: number[] = [];
  private s6: bigint[] = [];
  private e6: bigint[] = [];
  private c6: number[] = [];
  get count() {
    return this.s4.length + this.s6.length;
  }

  /** One CSV line; a line that is not a range is ignored. */
  private lines = 0;

  /**
   * One CSV line. A range that is not usable (unknown country, reversed) is
   * skipped; a line that is not a country-file line refuses the whole file:
   * DB-IP's city file, for one, has the continent (EU, NA, AS…, which read
   * as countries) in its third column.
   */
  add(line: string): void {
    this.lines += 1;
    if (this.lines > GEOIP_LIMITS.lines) throw new CountryDatabaseError('too many lines');
    if (line.length > GEOIP_LIMITS.lineLength) {
      throw new CountryDatabaseError(`line ${this.lines} is too long for a country file`);
    }
    if (line.trim() === '') return;
    const parts = line.split(',');
    if (parts.length !== 3) {
      throw new CountryDatabaseError(
        `line ${this.lines} has ${parts.length} columns, not 3: not DB-IP's country file`,
      );
    }
    const [rawStart, rawEnd, rawCc] = parts.map((p) => p.trim().replace(/^"|"$/g, ''));
    const cc = rawCc!.toUpperCase();
    // ZZ is DB-IP's "unknown"; anything else must be a country code.
    if (!COUNTRY.test(cc) || cc === 'ZZ') return;
    const s4 = ipv4ToNumber(rawStart!);
    if (s4 !== null) {
      const e4 = ipv4ToNumber(rawEnd!);
      if (e4 !== null && e4 >= s4) {
        if (this.count >= GEOIP_LIMITS.ranges) throw new CountryDatabaseError('too many ranges');
        this.s4.push(s4);
        this.e4.push(e4);
        this.c4.push(encode(cc));
      }
      return;
    }
    const s6 = ipv6ToBigInt(rawStart!);
    const e6 = s6 === null ? null : ipv6ToBigInt(rawEnd!);
    if (s6 !== null && e6 !== null && e6 >= s6) {
      if (this.count >= GEOIP_LIMITS.ranges) throw new CountryDatabaseError('too many ranges');
      this.s6.push(s6);
      this.e6.push(e6);
      this.c6.push(encode(cc));
    }
  }

  build(): CountryLookup {
    const { s4, e4, c4, s6, e6, c6 } = this;
    const o4 = order(s4.length, (a, b) => s4[a]! < s4[b]!);
    const at4 = (i: number) => (o4 ? o4[i]! : i);
    const starts4 = Uint32Array.from({ length: s4.length }, (_, i) => s4[at4(i)]!);
    const ends4 = Uint32Array.from({ length: s4.length }, (_, i) => e4[at4(i)]!);
    const cc4 = Uint16Array.from({ length: s4.length }, (_, i) => c4[at4(i)]!);
    const o6 = order(s6.length, (a, b) => s6[a]! < s6[b]!);
    const at6 = (i: number) => (o6 ? o6[i]! : i);
    const startsHi6 = BigUint64Array.from({ length: s6.length }, (_, i) => s6[at6(i)]! >> 64n);
    const startsLo6 = BigUint64Array.from({ length: s6.length }, (_, i) => s6[at6(i)]! & LOW64);
    const endsHi6 = BigUint64Array.from({ length: s6.length }, (_, i) => e6[at6(i)]! >> 64n);
    const endsLo6 = BigUint64Array.from({ length: s6.length }, (_, i) => e6[at6(i)]! & LOW64);
    const cc6 = Uint16Array.from({ length: s6.length }, (_, i) => c6[at6(i)]!);
    // The search assumes ranges that do not overlap, as DB-IP's never do.
    for (let i = 1; i < starts4.length; i++) {
      if (starts4[i]! <= ends4[i - 1]!) throw new CountryDatabaseError('overlapping IPv4 ranges');
    }
    for (let i = 1; i < startsHi6.length; i++) {
      const hi = startsHi6[i]!;
      const prevHi = endsHi6[i - 1]!;
      if (hi < prevHi || (hi === prevHi && startsLo6[i]! <= endsLo6[i - 1]!)) {
        throw new CountryDatabaseError('overlapping IPv6 ranges');
      }
    }
    this.s4 = this.e4 = this.c4 = this.c6 = [];
    this.s6 = this.e6 = [];
    // Built apart, so the lookup holds only the typed arrays, not this
    // scope's loading arrays.
    return lookupOver({ starts4, ends4, cc4, startsHi6, startsLo6, endsHi6, endsLo6, cc6 });
  }
}

interface Tables {
  starts4: Uint32Array;
  ends4: Uint32Array;
  cc4: Uint16Array;
  startsHi6: BigUint64Array;
  startsLo6: BigUint64Array;
  endsHi6: BigUint64Array;
  endsLo6: BigUint64Array;
  cc6: Uint16Array;
}

function lookupOver({
  starts4,
  ends4,
  cc4,
  startsHi6,
  startsLo6,
  endsHi6,
  endsLo6,
  cc6,
}: Tables): CountryLookup {
  /** The last index whose start is at or before the address, or -1. */
  const search = (n: number, atOrBefore: (i: number) => boolean): number => {
    let lo = 0;
    let hi = n - 1;
    let at = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (atOrBefore(mid)) {
        at = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return at;
  };
  const find4 = (ip: number): string | null => {
    const at = search(starts4.length, (i) => starts4[i]! <= ip);
    return at >= 0 && ip <= ends4[at]! ? decode(cc4[at]!) : null;
  };
  const find6 = (ip: bigint): string | null => {
    const hi = ip >> 64n;
    const lo = ip & LOW64;
    const at = search(
      startsHi6.length,
      (i) => startsHi6[i]! < hi || (startsHi6[i] === hi && startsLo6[i]! <= lo),
    );
    if (at < 0) return null;
    const inside = hi < endsHi6[at]! || (hi === endsHi6[at] && lo <= endsLo6[at]!);
    return inside ? decode(cc6[at]!) : null;
  };

  return {
    size: starts4.length + startsHi6.length,
    country(ip: string) {
      const n4 = ipv4ToNumber(ip);
      if (n4 !== null) return find4(n4);
      const n6 = ipv6ToBigInt(ip);
      if (n6 === null) return null;
      // An IPv4 address seen through a dual-stack socket (::ffff:a.b.c.d).
      if (n6 >> 32n === MAPPED_V4 >> 32n) return find4(Number(n6 & 0xffffffffn));
      return find6(n6);
    },
  };
}

/** A lookup from CSV text (tests, small files). */
export function parseCountryCsv(text: string): CountryLookup {
  const builder = new Builder();
  for (const line of text.split('\n')) builder.add(line.replace(/\r$/, ''));
  return builder.build();
}

/** Load the database file (`.csv` or `.csv.gz`), streamed line by line. */
export async function loadCountryDatabase(path: string): Promise<CountryLookup> {
  const file = createReadStream(path);
  const gunzip = path.endsWith('.gz') ? createGunzip() : null;
  const input = gunzip ? file.pipe(gunzip) : file;
  // A read error ends the gunzip stream too, so the loop below rejects.
  if (gunzip) file.on('error', (err) => gunzip.destroy(err));
  const lines = createInterface({ input, crlfDelay: Infinity });
  try {
    const builder = new Builder();
    for await (const line of lines) builder.add(line);
    const lookup = builder.build();
    if (lookup.size === 0) throw new CountryDatabaseError('the country database has no ranges');
    return lookup;
  } finally {
    // Every handle is closed, whatever ended the read.
    lines.close();
    gunzip?.destroy();
    file.destroy();
  }
}
