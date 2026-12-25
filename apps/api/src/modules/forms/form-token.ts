/**
 * Issued-at tokens for public forms (ADR-0014). The definition and the hosted
 * page hand one out; a submission must bring it back, at least
 * FORM_LIMITS.minFillMs and at most FORM_LIMITS.tokenMaxAgeMs later. It stops
 * simple bots that post straight to the endpoint, and bots that fill a form
 * faster than a person can. It is bound to the form, so a token for one form
 * does not work on another.
 *
 * Format: base64url(version | issued-at ms as 8 bytes | 16-byte HMAC-SHA-256
 * over a domain string, the public id and the payload). Signed with
 * UNSUBSCRIBE_SECRET under its own domain string, so it can never be confused
 * with an unsubscribe or tracking token.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { FORM_LIMITS } from '@mailora/shared';

const VERSION = 1;
const MAC_BYTES = 16;
const DOMAIN = 'mailora-form-issued-at';

function mac(secret: string, publicId: string, payload: Buffer): Buffer {
  return createHmac('sha256', secret)
    .update(DOMAIN)
    .update(publicId)
    .update(payload)
    .digest()
    .subarray(0, MAC_BYTES);
}

export function signFormToken(secret: string, publicId: string, now = Date.now()): string {
  const payload = Buffer.alloc(9);
  payload.writeUInt8(VERSION, 0);
  payload.writeBigUInt64BE(BigInt(now), 1);
  return Buffer.concat([payload, mac(secret, publicId, payload)]).toString('base64url');
}

export type FormTokenCheck = 'ok' | 'missing' | 'invalid' | 'too_fast' | 'expired';

export function checkFormToken(
  secret: string,
  publicId: string,
  token: unknown,
  now = Date.now(),
): FormTokenCheck {
  if (typeof token !== 'string' || token.length === 0) return 'missing';
  if (token.length > 64) return 'invalid';
  const raw = Buffer.from(token, 'base64url');
  if (raw.length !== 9 + MAC_BYTES || raw.readUInt8(0) !== VERSION) return 'invalid';
  const payload = raw.subarray(0, 9);
  if (!timingSafeEqual(raw.subarray(9), mac(secret, publicId, payload))) return 'invalid';
  const issuedAt = Number(payload.readBigUInt64BE(1));
  const age = now - issuedAt;
  if (age < FORM_LIMITS.minFillMs) return 'too_fast';
  if (age > FORM_LIMITS.tokenMaxAgeMs) return 'expired';
  return 'ok';
}
