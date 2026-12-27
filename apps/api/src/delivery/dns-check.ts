/**
 * DNS checks for sending domains (ADR-0011): DKIM (the record holds this
 * domain's key), SPF (one valid record, within the 10-lookup limit, not
 * `+all`, with the platform's include if one is configured) and DMARC (a
 * valid policy at the domain or a parent).
 *
 * Results are statuses and short codes only: record text is never stored or
 * logged. Lookups are bounded (SPF follows at most 10 includes).
 */
import type { DkimStatus, DmarcStatus, DomainCheckDetail, SpfStatus } from '@mailora/shared';
import { dkimRecordName } from './dkim.js';

/** The part of `node:dns/promises` Resolver used here (injectable for tests). */
export interface TxtResolver {
  resolveTxt(name: string): Promise<string[][]>;
}

export interface DomainCheckResult {
  dkim: DkimStatus;
  spf: { status: SpfStatus; detail: DomainCheckDetail | null; lookups: number | null };
  dmarc: { status: DmarcStatus; detail: DomainCheckDetail | null };
}

/** Answers that mean "no such record" rather than "could not ask". */
const NO_RECORD = new Set(['ENOTFOUND', 'ENODATA', 'NXDOMAIN', 'ENONAME']);

type Lookup = { records: string[] } | { error: true };

async function txt(resolver: TxtResolver, name: string): Promise<Lookup> {
  try {
    const answers = await resolver.resolveTxt(name);
    // A TXT record can be split into several strings: they are concatenated.
    return { records: answers.map((chunks) => chunks.join('')) };
  } catch (err) {
    const code = (err as { code?: string }).code ?? '';
    return NO_RECORD.has(code) ? { records: [] } : { error: true };
  }
}

/**
 * Whether the MAIL FROM domain has an SPF record that allows SES (ADR-0032);
 * null when the lookup failed (keep what is stored).
 */
export async function checkMailFromSpf(
  resolver: TxtResolver,
  name: string,
): Promise<boolean | null> {
  const lookup = await txt(resolver, name);
  if ('error' in lookup) return null;
  return lookup.records.some((record) => {
    const terms = record.trim().toLowerCase().split(/\s+/);
    return terms[0] === 'v=spf1' && terms.some((t) => /^[+]?include:amazonses\.com$/.test(t));
  });
}

/** `k=v; k=v` tag lists (DKIM, DMARC). */
function tags(record: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const part of record.split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    map.set(part.slice(0, i).trim().toLowerCase(), part.slice(i + 1).trim());
  }
  return map;
}

export async function checkDkim(
  resolver: TxtResolver,
  domain: string,
  selector: string,
  publicKey: string,
): Promise<DkimStatus> {
  const result = await txt(resolver, dkimRecordName(selector, domain));
  if ('error' in result) return 'error';
  if (result.records.length === 0) return 'not_found';
  const matches = result.records.some((record) => {
    const t = tags(record);
    const version = t.get('v');
    if (version !== undefined && version !== 'DKIM1') return false;
    return (t.get('p') ?? '').replace(/\s+/g, '') === publicKey;
  });
  return matches ? 'verified' : 'mismatch';
}

/** Terms that cost a DNS lookup under RFC 7208 §4.6.4. */
const LOOKUP_TERM = /^[+?~-]?(include:|a\b|a:|a\/|mx\b|mx:|mx\/|ptr\b|ptr:|exists:)|^redirect=/i;
const MAX_LOOKUPS = 10;

export async function checkSpf(
  resolver: TxtResolver,
  domain: string,
  requiredInclude?: string,
): Promise<DomainCheckResult['spf']> {
  const spfOf = async (name: string): Promise<{ error: true } | { records: string[] }> => {
    const r = await txt(resolver, name);
    if ('error' in r) return r;
    return { records: r.records.filter((v) => /^v=spf1(\s|$)/i.test(v.trim())) };
  };
  const root = await spfOf(domain);
  if ('error' in root) return { status: 'error', detail: null, lookups: null };
  if (root.records.length === 0) return { status: 'missing', detail: null, lookups: null };
  if (root.records.length > 1) {
    return { status: 'invalid', detail: 'multiple_records', lookups: null };
  }
  const rootTerms = root.records[0]!.trim().split(/\s+/).slice(1);
  if (rootTerms.some((t) => /^\+?all$/i.test(t))) {
    return { status: 'invalid', detail: 'allows_everyone', lookups: null };
  }

  // Count lookups through includes and redirects, following every one at any
  // depth until the limit is passed, as a receiver would; each fetch follows a
  // counted lookup, so at most 11 are made even for a record that includes
  // itself. Also look for the required include (AUD-177).
  let lookups = 0;
  let included = false;
  let failed = false;
  const want = requiredInclude?.toLowerCase();
  const walk = async (terms: string[]): Promise<void> => {
    // RFC 7208 §6.1: a redirect is ignored when the record has an `all`.
    const hasAll = terms.some((t) => /^[+?~-]?all$/i.test(t));
    for (const term of terms) {
      if (!LOOKUP_TERM.test(term)) continue;
      const redirect = /^redirect=(.+)$/i.exec(term)?.[1];
      if (redirect && hasAll) continue;
      lookups += 1;
      const target = /^[+?~-]?include:(.+)$/i.exec(term)?.[1] ?? redirect;
      if (!target) continue;
      if (want && target.toLowerCase() === want) included = true;
      if (lookups > MAX_LOOKUPS) return;
      // Macros cannot be expanded here; they are counted but not followed.
      if (target.includes('%')) continue;
      const nested = await spfOf(target.toLowerCase());
      if ('error' in nested) {
        failed = true;
        continue;
      }
      if (nested.records.length !== 1) continue;
      await walk(nested.records[0]!.trim().split(/\s+/).slice(1));
      if (lookups > MAX_LOOKUPS) return;
    }
  };
  await walk(rootTerms);
  if (lookups > MAX_LOOKUPS) return { status: 'invalid', detail: 'too_many_lookups', lookups };
  if (want && !included) {
    // An unreachable include might have been the one: say so rather than guess.
    return failed
      ? { status: 'error', detail: null, lookups }
      : { status: 'not_included', detail: null, lookups };
  }
  return { status: 'ok', detail: null, lookups };
}

/**
 * DMARC applies from the domain's own `_dmarc` record or, failing that, its
 * organisational domain's. Without the public suffix list this checks each
 * parent down to two labels (`news.example.co.uk` → `example.co.uk` → `co.uk`).
 */
export async function checkDmarc(
  resolver: TxtResolver,
  domain: string,
): Promise<DomainCheckResult['dmarc']> {
  const labels = domain.split('.');
  for (let i = 0; i <= labels.length - 2; i += 1) {
    const name = `_dmarc.${labels.slice(i).join('.')}`;
    const result = await txt(resolver, name);
    if ('error' in result) return { status: 'error', detail: null };
    const records = result.records.filter((r) => /^v=DMARC1\s*(;|$)/i.test(r.trim()));
    if (records.length === 0) continue;
    if (records.length > 1) return { status: 'invalid', detail: 'multiple_records' };
    const t = tags(records[0]!);
    const policy = t.get('p')?.toLowerCase();
    if (policy !== 'none' && policy !== 'quarantine' && policy !== 'reject') {
      return { status: 'invalid', detail: 'syntax' };
    }
    // A record found at a parent applies its subdomain policy, `sp=`, when it
    // has a valid one (RFC 7489 §6.3, AUD-178).
    const sub = i > 0 ? t.get('sp')?.toLowerCase() : undefined;
    const applied = sub === 'none' || sub === 'quarantine' || sub === 'reject' ? sub : policy;
    // Strict DKIM alignment: only mail from exactly this domain passes when
    // signed with its key, so Mailora signs no subdomain sender with it.
    const strict = t.get('adkim')?.toLowerCase() === 's';
    return { status: applied, detail: strict ? 'strict_alignment' : null };
  }
  return { status: 'missing', detail: null };
}

export async function checkDomainDns(
  resolver: TxtResolver,
  domain: { domain: string; dkimSelector: string; dkimPublicKey: string },
  options: { spfInclude?: string } = {},
): Promise<DomainCheckResult> {
  const [dkim, spf, dmarc] = await Promise.all([
    checkDkim(resolver, domain.domain, domain.dkimSelector, domain.dkimPublicKey),
    checkSpf(resolver, domain.domain, options.spfInclude),
    checkDmarc(resolver, domain.domain),
  ]);
  return { dkim, spf, dmarc };
}
