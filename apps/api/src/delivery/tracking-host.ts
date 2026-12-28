/**
 * Custom tracking domains (ADR-0037): a host under a sending domain, such as
 * `click.acme.example`, that the customer points at Mailora with a CNAME.
 * Tracked links use it only once it is `live`: the CNAME is right and Mailora
 * itself answers on it over HTTPS with a valid certificate.
 */
import type { TrackingHostStatus } from '@mailora/shared';
import { fetchImage } from '../modules/images/fetch.js';

/** The part of `node:dns/promises` Resolver used here (injectable for tests). */
export interface CnameResolver {
  resolveCname(name: string): Promise<string[]>;
}

export interface TrackingHostDeps {
  /** The host the CNAME must name: the one in APP_ORIGIN. */
  target: string;
  resolver: CnameResolver;
  /** Whether Mailora answers on the host over HTTPS. */
  probe: (host: string) => Promise<boolean>;
}

/** What GET /api/t/ready answers. */
export const TRACKING_READY_BODY = 'mailora-tracking';

const NO_RECORD = new Set(['ENOTFOUND', 'ENODATA', 'NXDOMAIN', 'ENONAME']);
const bare = (name: string) => name.toLowerCase().replace(/\.$/, '');

export async function checkTrackingHost(
  deps: TrackingHostDeps,
  host: string,
): Promise<TrackingHostStatus> {
  let names: string[];
  try {
    names = await deps.resolver.resolveCname(host);
  } catch (err) {
    return NO_RECORD.has((err as { code?: string }).code ?? '') ? 'not_found' : 'error';
  }
  if (names.length === 0) return 'not_found';
  if (!names.every((n) => bare(n) === bare(deps.target))) return 'mismatch';
  return (await deps.probe(host)) ? 'live' : 'awaiting_certificate';
}

/** Public addresses only, a valid certificate, no redirect to another host, a tiny reply. */
export async function probeTrackingHost(host: string): Promise<boolean> {
  const res = await fetchImage(`https://${host}/api/t/ready`, {
    timeoutMs: 5000,
    maxBytes: 64,
    accept: 'text/plain',
    userAgent: 'Mailora-TrackingCheck/1',
  });
  return (
    res.ok &&
    new URL(res.finalUrl).hostname === host &&
    res.body.toString('utf8') === TRACKING_READY_BODY
  );
}

/** Where a message's tracked links point: the domain's own host once live, else Mailora's. */
export function trackingOrigin(
  appOrigin: string,
  domain: { trackingHost: string | null; trackingStatus: TrackingHostStatus | null } | null,
): string {
  return domain?.trackingHost && domain.trackingStatus === 'live'
    ? `https://${domain.trackingHost}`
    : appOrigin;
}
