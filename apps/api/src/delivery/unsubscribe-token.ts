/**
 * Unsubscribe links (ADR-0010). Each recipient gets a token naming the
 * organisation, campaign and contact, signed with HMAC-SHA-256 under
 * UNSUBSCRIBE_SECRET. The token carries ids only (no address), never expires
 * (an unsubscribe link must keep working), and cannot be forged or altered
 * without the secret. A version byte allows rotating the format.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Used when UNSUBSCRIBE_SECRET is unset outside production, so local links
 * work out of the box. Production refuses to start with it (or without one).
 */
export const DEV_UNSUBSCRIBE_SECRET = 'mailora-development-only-unsubscribe-secret';

const VERSION = 1;
const MAC_BYTES = 16;
const PAYLOAD_BYTES = 1 + 16 * 3;
const TOKEN_LENGTH = Math.ceil(((PAYLOAD_BYTES + MAC_BYTES) * 4) / 3);
const DOMAIN = 'mailora-unsubscribe';

export interface UnsubscribeTarget {
  organisationId: string;
  campaignId: string;
  contactId: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function uuidBytes(id: string): Buffer {
  const lower = id.toLowerCase();
  if (!UUID.test(lower)) throw new Error('Not a UUID');
  return Buffer.from(lower.replaceAll('-', ''), 'hex');
}

function bytesUuid(bytes: Buffer): string {
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function mac(secret: string, payload: Buffer): Buffer {
  return createHmac('sha256', secret)
    .update(DOMAIN)
    .update(payload)
    .digest()
    .subarray(0, MAC_BYTES);
}

export function signUnsubscribeToken(secret: string, target: UnsubscribeTarget): string {
  const payload = Buffer.concat([
    Buffer.from([VERSION]),
    uuidBytes(target.organisationId),
    uuidBytes(target.campaignId),
    uuidBytes(target.contactId),
  ]);
  return Buffer.concat([payload, mac(secret, payload)]).toString('base64url');
}

/** The target of a genuine token, or null for anything else. */
export function verifyUnsubscribeToken(secret: string, token: string): UnsubscribeTarget | null {
  if (token.length !== TOKEN_LENGTH || !/^[A-Za-z0-9_-]+$/.test(token)) return null;
  const raw = Buffer.from(token, 'base64url');
  if (raw.length !== PAYLOAD_BYTES + MAC_BYTES) return null;
  const payload = raw.subarray(0, PAYLOAD_BYTES);
  if (!timingSafeEqual(raw.subarray(PAYLOAD_BYTES), mac(secret, payload))) return null;
  if (payload[0] !== VERSION) return null;
  return {
    organisationId: bytesUuid(payload.subarray(1, 17)),
    campaignId: bytesUuid(payload.subarray(17, 33)),
    contactId: bytesUuid(payload.subarray(33, 49)),
  };
}

/** The page a person opens from the email's footer link. */
export const unsubscribePageUrl = (appOrigin: string, token: string) =>
  `${appOrigin}/unsubscribe/${token}`;

/** The RFC 8058 one-click endpoint, for the List-Unsubscribe header. */
export const unsubscribeOneClickUrl = (appOrigin: string, token: string) =>
  `${appOrigin}/api/unsubscribe/${token}`;
