/**
 * Amazon SNS message verification (ADR-0010), for SES events delivered to
 * an HTTPS subscription. Follows AWS's documented procedure:
 *
 *  - the topic must be one this installation subscribed (allow-list);
 *  - the signing certificate URL and the subscription URL must be HTTPS on
 *    an SNS host (`sns.<region>.amazonaws.com[.cn]`), so a forged message
 *    cannot make the server fetch an arbitrary address (SSRF);
 *  - the signature (SHA1withRSA for version 1, SHA256withRSA for version 2)
 *    must verify over the canonical string, with the certificate from AWS.
 *
 * Certificates are cached in memory (a few, for a day). Fetches time out,
 * refuse redirects and are size-limited.
 */
import { createVerify, X509Certificate } from 'node:crypto';
import { z } from 'zod';
import { normaliseMessageId } from './message-id.js';

export const snsMessageSchema = z.object({
  Type: z.enum(['Notification', 'SubscriptionConfirmation', 'UnsubscribeConfirmation']),
  MessageId: z.string().min(1).max(200),
  TopicArn: z.string().min(1).max(400),
  Subject: z.string().max(400).optional(),
  Message: z.string().max(200_000),
  Timestamp: z.string().min(1).max(64),
  SignatureVersion: z.enum(['1', '2']),
  Signature: z.string().min(1).max(4096),
  SigningCertURL: z.string().min(1).max(500),
  SubscribeURL: z.string().max(2000).optional(),
  Token: z.string().max(2000).optional(),
});
export type SnsMessage = z.infer<typeof snsMessageSchema>;

const SNS_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/;

/** An HTTPS URL on an SNS host, with no credentials or unusual port. */
export function isSnsUrl(value: string, kind: 'certificate' | 'subscribe'): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
  if (!SNS_HOST.test(url.hostname)) return false;
  // SNS signing certificates are published at one path shape; anything else
  // would only make the server fetch arbitrary files from AWS.
  return kind === 'certificate'
    ? /^\/SimpleNotificationService-[A-Za-z0-9]{1,64}\.pem$/.test(url.pathname) && !url.search
    : true;
}

/** The canonical string AWS signs, by message type. */
export function snsStringToSign(m: SnsMessage): string {
  const keys =
    m.Type === 'Notification'
      ? (['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type'] as const)
      : ([
          'Message',
          'MessageId',
          'SubscribeURL',
          'Timestamp',
          'Token',
          'TopicArn',
          'Type',
        ] as const);
  let out = '';
  for (const key of keys) {
    const value = m[key];
    // Subject is signed only when present.
    if (value === undefined) continue;
    out += `${key}\n${value}\n`;
  }
  return out;
}

export type CertificateFetcher = (url: string) => Promise<string>;

/** Fetch PEM certificates from SNS, cached. */
export function createCertificateFetcher(
  fetchImpl: typeof fetch = fetch,
  options: { ttlMs?: number; maxEntries?: number } = {},
): CertificateFetcher {
  const ttl = options.ttlMs ?? 24 * 3600 * 1000;
  const max = options.maxEntries ?? 10;
  const cache = new Map<string, { pem: string; at: number }>();
  return async (url) => {
    const hit = cache.get(url);
    if (hit && Date.now() - hit.at < ttl) return hit.pem;
    const response = await fetchImpl(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(`Certificate fetch failed: ${response.status}`);
    const pem = await response.text();
    if (pem.length > 16 * 1024 || !pem.includes('-----BEGIN CERTIFICATE-----')) {
      throw new Error('Not a certificate');
    }
    if (cache.size >= max) cache.delete(cache.keys().next().value!);
    cache.set(url, { pem, at: Date.now() });
    return pem;
  };
}

export type SnsVerdict =
  { ok: true } | { ok: false; reason: 'topic' | 'certificate_url' | 'certificate' | 'signature' };

export async function verifySnsMessage(
  m: SnsMessage,
  allowedTopics: readonly string[],
  fetchCertificate: CertificateFetcher,
  now: Date = new Date(),
): Promise<SnsVerdict> {
  if (!allowedTopics.includes(m.TopicArn)) return { ok: false, reason: 'topic' };
  if (!isSnsUrl(m.SigningCertURL, 'certificate')) return { ok: false, reason: 'certificate_url' };
  let pem: string;
  try {
    pem = await fetchCertificate(m.SigningCertURL);
    const cert = new X509Certificate(pem);
    if (new Date(cert.validTo) < now || new Date(cert.validFrom) > now) {
      return { ok: false, reason: 'certificate' };
    }
  } catch {
    return { ok: false, reason: 'certificate' };
  }
  const verifier = createVerify(m.SignatureVersion === '2' ? 'RSA-SHA256' : 'RSA-SHA1');
  verifier.update(snsStringToSign(m), 'utf8');
  let valid = false;
  try {
    valid = verifier.verify(pem, m.Signature, 'base64');
  } catch {
    valid = false;
  }
  return valid ? { ok: true } : { ok: false, reason: 'signature' };
}

/**
 * What Mailora needs from an SES event (notification or event publishing
 * format). Addresses in the event are not read: one message goes to one
 * recipient, so the message id identifies them.
 */
export interface SesEvent {
  type: 'Bounce' | 'Complaint' | 'Delivery' | 'Reject' | 'Other';
  messageIds: string[];
  bounceType: string | null;
  bounceSubType: string | null;
  complaintFeedbackType: string | null;
  timestamp: Date | null;
  /** When the provider accepted the message. */
  sentAt: Date | null;
}

const short = (v: unknown, max = 100) => (typeof v === 'string' ? v.slice(0, max) : null);

function isoDate(v: unknown): Date | null {
  if (typeof v !== 'string') return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Parse an SES event from an SNS notification's Message. Null if it is not one. */
export function parseSesEvent(message: string): SesEvent | null {
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(message);
    if (typeof parsed !== 'object' || parsed === null) return null;
    body = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const kind = short(body.notificationType) ?? short(body.eventType);
  if (!kind) return null;
  const mail = (body.mail ?? {}) as Record<string, unknown>;
  const headers = (mail.commonHeaders ?? {}) as Record<string, unknown>;
  // The Message-ID header has angle brackets; stored ids do not.
  const ids = [short(mail.messageId, 300), short(headers.messageId, 300)]
    .map((v) => normaliseMessageId(v))
    .filter((v): v is string => Boolean(v));
  const bounce = (body.bounce ?? {}) as Record<string, unknown>;
  const complaint = (body.complaint ?? {}) as Record<string, unknown>;
  const delivery = (body.delivery ?? {}) as Record<string, unknown>;
  const type =
    kind === 'Bounce' || kind === 'Complaint' || kind === 'Delivery' || kind === 'Reject'
      ? kind
      : 'Other';
  return {
    type,
    messageIds: [...new Set(ids)],
    bounceType: short(bounce.bounceType, 40),
    bounceSubType: short(bounce.bounceSubType, 40),
    complaintFeedbackType: short(complaint.complaintFeedbackType, 40),
    timestamp:
      isoDate(bounce.timestamp) ??
      isoDate(complaint.timestamp) ??
      isoDate(delivery.timestamp) ??
      isoDate(mail.timestamp),
    sentAt: isoDate(mail.timestamp),
  };
}
