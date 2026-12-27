/**
 * Engagement tracking (ADR-0012).
 *
 * - When a campaign is prepared for sending, its HTML links (http and https,
 *   without personalised parts) are numbered and stored, and each `href` is
 *   replaced by a placeholder; an open placeholder goes before `</body>`.
 * - For each recipient the placeholders become links to Mailora carrying one
 *   signed token (organisation, campaign, recipient). A click names the link
 *   by number and is redirected only to the stored address, so the endpoint
 *   cannot be used to redirect anywhere else.
 * - Requests are classified from the user agent alone (never stored): the
 *   device class, the email client family, and whether it looked automated
 *   (a privacy proxy such as Apple Mail Privacy Protection, or a security
 *   scanner). Classification is a heuristic, and reports say so.
 *
 * The plain-text part is left as written: its links are not tracked.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  ANALYTICS_LIMITS,
  type DeviceClass,
  type EmailClient,
  type EventAgent,
} from '@mailora/shared';

const VERSION = 1;
const MAC_BYTES = 16;
const PAYLOAD_BYTES = 1 + 16 + 16 + 8;
const TOKEN_LENGTH = Math.ceil(((PAYLOAD_BYTES + MAC_BYTES) * 4) / 3);
/** Domain separation: the same secret also signs unsubscribe links. */
const DOMAIN = 'mailora-tracking';

export interface TrackingTarget {
  organisationId: string;
  campaignId: string;
  recipientId: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const uuidBytes = (id: string) => {
  const lower = id.toLowerCase();
  if (!UUID.test(lower)) throw new Error('Not a UUID');
  return Buffer.from(lower.replaceAll('-', ''), 'hex');
};
const bytesUuid = (b: Buffer) => {
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};
const mac = (secret: string, payload: Buffer) =>
  createHmac('sha256', secret).update(DOMAIN).update(payload).digest().subarray(0, MAC_BYTES);

export function signTrackingToken(secret: string, target: TrackingTarget): string {
  if (!Number.isSafeInteger(target.recipientId) || target.recipientId < 1) {
    throw new Error('Invalid recipient id');
  }
  const id = Buffer.alloc(8);
  id.writeBigUInt64BE(BigInt(target.recipientId));
  const payload = Buffer.concat([
    Buffer.from([VERSION]),
    uuidBytes(target.organisationId),
    uuidBytes(target.campaignId),
    id,
  ]);
  return Buffer.concat([payload, mac(secret, payload)]).toString('base64url');
}

export function verifyTrackingToken(secret: string, token: string): TrackingTarget | null {
  if (token.length !== TOKEN_LENGTH || !/^[A-Za-z0-9_-]+$/.test(token)) return null;
  const raw = Buffer.from(token, 'base64url');
  if (raw.length !== PAYLOAD_BYTES + MAC_BYTES) return null;
  const payload = raw.subarray(0, PAYLOAD_BYTES);
  if (!timingSafeEqual(raw.subarray(PAYLOAD_BYTES), mac(secret, payload))) return null;
  if (payload[0] !== VERSION) return null;
  const recipientId = payload.readBigUInt64BE(33);
  if (recipientId < 1n || recipientId > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return {
    organisationId: bytesUuid(payload.subarray(1, 17)),
    campaignId: bytesUuid(payload.subarray(17, 33)),
    recipientId: Number(recipientId),
  };
}

const OPEN_PLACEHOLDER = '{{mlrt-open}}';
const LINK_PLACEHOLDER = /\{\{mlrt-(\d{1,3})\}\}/g;

function unescapeAttribute(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/**
 * The address to store and redirect to: parsed as a URL with a host,
 * percent-encoded (so a Location header can carry it) and within the stored
 * length. Anything else is left in the email untracked.
 */
function normaliseLink(raw: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
    return null;
  }
  const href = parsed.href;
  return href.length >= 8 && href.length <= 2048 ? href : null;
}

/**
 * Number the email's links and put placeholders in their place. Links with
 * merge tokens (personalised, such as the unsubscribe link) are left alone,
 * as are mailto:, tel: and anchors.
 */
export function prepareTracking(
  html: string,
  options: {
    trackOpens: boolean;
    trackClicks: boolean;
    /**
     * Links numbered by an earlier version of this email (a transactional
     * email changed while paused, ADR-0028): a URL keeps its number, and new
     * URLs are numbered after the highest, so sent emails' links stay right.
     */
    known?: ReadonlyMap<string, number>;
  },
): { html: string; links: string[]; added: Array<{ idx: number; url: string }> } {
  const links: string[] = [];
  const added: Array<{ idx: number; url: string }> = [];
  const index = new Map<string, number>();
  let next = Math.max(-1, ...(options.known?.values() ?? [])) + 1;
  let out = html;
  if (options.trackClicks) {
    out = out.replace(
      /(<a\b[^>]*?\shref=")([^"]*)(")/gi,
      (whole, start: string, raw: string, end: string) => {
        if (!/^https?:\/\//i.test(raw) || raw.includes('{{')) return whole;
        const url = normaliseLink(unescapeAttribute(raw));
        if (!url) return whole;
        let n = index.get(url);
        if (n === undefined) {
          n = options.known?.get(url);
          if (n === undefined) {
            // Past the limit a link is simply not tracked.
            if (next >= ANALYTICS_LIMITS.linksPerCampaign) return whole;
            n = next;
            next += 1;
            added.push({ idx: n, url });
          }
          links.push(url);
          index.set(url, n);
        }
        return `${start}{{mlrt-${n}}}${end}`;
      },
    );
  }
  if (options.trackOpens) {
    const close = out.search(/<\/body>/i);
    out =
      close === -1
        ? out + OPEN_PLACEHOLDER
        : out.slice(0, close) + OPEN_PLACEHOLDER + out.slice(close);
  }
  return { html: out, links, added };
}

export const trackingClickUrl = (origin: string, token: string, idx: number) =>
  `${origin}/api/t/c/${token}/${idx}`;
export const trackingOpenUrl = (origin: string, token: string) => `${origin}/api/t/o/${token}.gif`;

/** Fill one recipient's tracking placeholders. */
export function personaliseTracking(html: string, origin: string, token: string): string {
  return html
    .replace(LINK_PLACEHOLDER, (_m, n: string) => trackingClickUrl(origin, token, Number(n)))
    .replace(
      OPEN_PLACEHOLDER,
      `<img src="${trackingOpenUrl(origin, token)}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0;" />`,
    );
}

/** Remove placeholders (for a recipient row without an id, which cannot happen in practice). */
export const stripTracking = (html: string) =>
  html.replace(LINK_PLACEHOLDER, '#').replace(OPEN_PLACEHOLDER, '');

const SCANNERS =
  /bot\b|crawler|spider|python|curl\/|wget|go-http|java\/|okhttp|libwww|httpclient|axios|node-fetch|scanner|barracuda|mimecast|proofpoint|messagelabs|symantec|trend ?micro|forcepoint|ironport|fortiguard|sophos|safelinks|microsoft office protocol|headless|phantomjs|preview/i;

/** How a tracking request looked, from its user agent (which is not stored). */
export function classifyRequest(
  userAgent: string | undefined,
  method: string,
): { agent: EventAgent; client: EmailClient; device: DeviceClass } {
  const ua = (userAgent ?? '').trim();
  const client = clientOf(ua);
  const device = deviceOf(ua);
  // HEAD requests and empty user agents come from software checking links.
  if (method === 'HEAD' || ua === '' || SCANNERS.test(ua))
    return { agent: 'scanner', client, device };
  // Apple Mail Privacy Protection fetches images for the reader with this bare value.
  if (ua === 'Mozilla/5.0')
    return { agent: 'privacy_proxy', client: 'apple_mail', device: 'unknown' };
  return { agent: 'person', client, device };
}

function clientOf(ua: string): EmailClient {
  if (/GoogleImageProxy|Gmail/i.test(ua)) return 'gmail';
  if (/YahooMailProxy|Yahoo/i.test(ua)) return 'yahoo';
  if (/Outlook|Microsoft Office|MSOffice|ms-office/i.test(ua)) return 'outlook';
  if (/Thunderbird/i.test(ua)) return 'thunderbird';
  if (/(iPhone|iPad|Macintosh).*AppleWebKit/i.test(ua) && !/Safari|Chrome|CriOS|FxiOS/i.test(ua)) {
    return 'apple_mail';
  }
  if (/Chrome|Firefox|Safari|Edg\//i.test(ua)) return 'browser';
  return 'other';
}

function deviceOf(ua: string): DeviceClass {
  if (/GoogleImageProxy|YahooMailProxy/i.test(ua) || ua === 'Mozilla/5.0' || ua === '')
    return 'unknown';
  if (/iPad|Tablet|Android(?!.*Mobile)/i.test(ua)) return 'tablet';
  if (/iPhone|iPod|Android.*Mobile|Mobile|Windows Phone/i.test(ua)) return 'mobile';
  if (/Windows|Macintosh|X11|Linux|CrOS/i.test(ua)) return 'desktop';
  return 'unknown';
}

/** A transparent 1×1 GIF. */
export const PIXEL_GIF = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  'base64',
);
