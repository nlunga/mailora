/**
 * Sending domains and deliverability (ADR-0011).
 *
 * An organisation proves it controls a domain by publishing the DKIM public
 * key Mailora generated for it. Once that record is found (and, with Amazon
 * SES, SES has verified the same key), campaigns may send from the domain or
 * its subdomains, signed with that key, so DMARC passes through DKIM
 * alignment. SPF and DMARC are checked and explained but do not gate sending.
 */
import { z } from 'zod';

export const SENDING_DOMAIN_LIMITS = {
  perOrganisation: 10,
} as const;

/**
 * - `unchecked`: not looked up yet.
 * - `not_found`: no DKIM record at the selector.
 * - `mismatch`: a record exists but does not hold this domain's key.
 * - `verified`: the record holds this domain's key.
 * - `error`: DNS could not be queried (timeout, server failure): try again.
 */
export const DKIM_STATUSES = ['unchecked', 'not_found', 'mismatch', 'verified', 'error'] as const;
export type DkimStatus = (typeof DKIM_STATUSES)[number];

/**
 * - `missing`: no SPF record (recommended, not required: Mailora's mail is
 *   authenticated through DKIM).
 * - `invalid`: more than one SPF record, more than 10 DNS lookups, or `+all`.
 * - `not_included`: valid, but without the include the platform asks for.
 */
export const SPF_STATUSES = [
  'unchecked',
  'missing',
  'ok',
  'invalid',
  'not_included',
  'error',
] as const;
export type SpfStatus = (typeof SPF_STATUSES)[number];

/** `none`, `quarantine` and `reject` are the published policy. */
export const DMARC_STATUSES = [
  'unchecked',
  'missing',
  'none',
  'quarantine',
  'reject',
  'invalid',
  'error',
] as const;
export type DmarcStatus = (typeof DMARC_STATUSES)[number];

/**
 * The delivery provider's own verification of the domain.
 * - `pending`: not registered or not yet verified by the provider.
 * - `not_applicable`: the provider needs no registration (SMTP relay; Mailora signs).
 * - `failed`: the provider refused it (see the detail code).
 */
export const PROVIDER_DOMAIN_STATUSES = [
  'pending',
  'verified',
  'failed',
  'not_applicable',
] as const;
export type ProviderDomainStatus = (typeof PROVIDER_DOMAIN_STATUSES)[number];

/**
 * A custom MAIL FROM domain (ADR-0032), Amazon SES only: `bounce.<domain>`
 * becomes the envelope sender, so SPF aligns with the From domain too.
 * SES falls back to its own MAIL FROM while the records are missing, so it
 * never stops a domain from sending.
 */
export const MAIL_FROM_LABEL = 'bounce';
/** SES's own answer about the MX record: `pending` until SES finds it (ADR-0032). */
export const MAIL_FROM_STATUSES = ['pending', 'verified'] as const;
export type MailFromStatus = (typeof MAIL_FROM_STATUSES)[number];
/** The MAIL FROM domain, or null when the name would be too long for DNS. */
export const mailFromDomainFor = (domain: string): string | null => {
  const name = `${MAIL_FROM_LABEL}.${domain}`;
  return name.length <= 253 ? name : null;
};

/**
 * A custom tracking domain (ADR-0037): `<label>.<domain>` points at Mailora,
 * and tracked links use it once it is `live`.
 * - `not_found`: no CNAME record; `mismatch`: it points somewhere else.
 * - `awaiting_certificate`: the record is right; HTTPS does not answer yet.
 * - `error`: DNS could not be queried: try again.
 */
export const TRACKING_HOST_STATUSES = [
  'unchecked',
  'not_found',
  'mismatch',
  'awaiting_certificate',
  'live',
  'error',
] as const;
export type TrackingHostStatus = (typeof TRACKING_HOST_STATUSES)[number];
export const TRACKING_LABEL_DEFAULT = 'click';

export const trackingHostSchema = z.object({
  /** The part before the domain: one DNS label. */
  label: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/, 'Use letters, numbers and hyphens only')
    .refine((v) => v !== MAIL_FROM_LABEL && v !== 'www', 'Choose another name'),
});
export type TrackingHostInput = z.infer<typeof trackingHostSchema>;

/** Codes the checks record next to a status. Never DNS text from the record itself. */
export const DOMAIN_CHECK_DETAILS = [
  'multiple_records',
  'too_many_lookups',
  'allows_everyone',
  'syntax',
  'domain_in_use',
  'provider_refused',
  'provider_error',
  'provider_dkim_failed',
  // DMARC asks for strict DKIM alignment (adkim=s): only the exact domain is signed (AUD-178).
  'strict_alignment',
] as const;
export type DomainCheckDetail = (typeof DOMAIN_CHECK_DETAILS)[number];

/** Ready to send from: DKIM found, and the provider (if it needs to) has verified the domain. */
export function isDomainReady(d: { dkimStatus: DkimStatus; providerStatus: ProviderDomainStatus }) {
  return (
    d.dkimStatus === 'verified' &&
    (d.providerStatus === 'verified' || d.providerStatus === 'not_applicable')
  );
}

/** The sending domain that covers a sender domain: the same domain or a parent of it. */
export function coveringDomain<T extends { domain: string }>(
  senderDomain: string,
  domains: readonly T[],
): T | null {
  const d = senderDomain.toLowerCase();
  let best: T | null = null;
  for (const candidate of domains) {
    if (d === candidate.domain || d.endsWith(`.${candidate.domain}`)) {
      if (!best || candidate.domain.length > best.domain.length) best = candidate;
    }
  }
  return best;
}

/** WHATWG URL (browsers and Node both have it; this package uses neither's type library). */
const WhatwgUrl = (globalThis as unknown as { URL: new (input: string) => { hostname: string } })
  .URL;

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
const RESERVED = new Set(['localhost', 'local', 'internal', 'invalid', 'localdomain', 'home.arpa']);

/**
 * A registrable-looking DNS name: lower case, IDN in punycode, at least two
 * labels, no IP addresses, no names that never resolve publicly.
 */
export function normaliseDomain(input: string): string | null {
  let value = input.trim().toLowerCase().replace(/\.$/, '');
  if (!value || value.length > 253 || /[\s/@:?#[\]\\]/.test(value)) return null;
  if (!/^[\x21-\x7e]+$/.test(value)) {
    try {
      value = new WhatwgUrl(`http://${value}`).hostname;
    } catch {
      return null;
    }
  }
  const labels = value.split('.');
  if (labels.length < 2 || !labels.every((l) => LABEL.test(l))) return null;
  const tld = labels.at(-1)!;
  if (!/^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/.test(tld)) return null;
  if (RESERVED.has(tld) || RESERVED.has(labels.slice(-2).join('.'))) return null;
  return value;
}

export const sendingDomainCreateSchema = z.object({
  domain: z
    .string()
    .max(300)
    .transform((v, ctx) => {
      const d = normaliseDomain(v);
      if (!d) {
        ctx.addIssue({
          code: 'custom',
          message: 'Enter a domain name such as example.com, without http:// or an address.',
        });
        return z.NEVER;
      }
      return d;
    }),
});
export type SendingDomainCreateInput = z.input<typeof sendingDomainCreateSchema>;

/**
 * Warning thresholds for the deliverability dashboard. Mailbox providers ask
 * bulk senders to keep spam complaints under 0.3% (ideally under 0.1%), and
 * hard bounces of a few percent suggest an out-of-date list.
 */
export const DELIVERABILITY_THRESHOLDS = {
  bounceRateWarning: 0.02,
  bounceRateCritical: 0.05,
  complaintRateWarning: 0.001,
  complaintRateCritical: 0.003,
  /** Below this many sent in the period, rates are not judged. */
  minimumVolume: 100,
  /** Sent in the last day above this multiple of the daily average (and at least `minimumVolume`) is unusual. */
  spikeFactor: 5,
  periodDays: 30,
} as const;

/**
 * Deliverability settings (ADR-0030): soft bounces in a row after which an
 * address counts as bounced; null: never.
 */
export const SOFT_BOUNCE_LIMITS = { min: 2, max: 10, default: 3 } as const;

export const deliverabilitySettingsSchema = z
  .object({
    softBounceLimit: z
      .number()
      .int()
      .min(SOFT_BOUNCE_LIMITS.min)
      .max(SOFT_BOUNCE_LIMITS.max)
      .nullable(),
  })
  .strict();
export type DeliverabilitySettings = z.infer<typeof deliverabilitySettingsSchema>;
