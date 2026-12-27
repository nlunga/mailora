/**
 * Signed bounce addresses (ADR-0031). With an SMTP relay, each message's
 * envelope sender (Return-Path) is `<local>+<recipient id>.<signature>@<domain>`
 * of the configured bounce address, so a bounce report reaching that mailbox
 * names the send it is about. The signature covers the recipient row and the
 * address mailed: a report is acted on only for the address that was mailed,
 * so a forged report (anyone who saw the Return-Path, i.e. the recipient) can
 * at worst bounce that recipient's own address.
 *
 * Lower-case hex, because some mail systems lower-case the envelope address.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

/** 80 bits: guessing a signature for another address is out of reach. */
const SIGNATURE_HEX = 20;
/** Keeps these signatures apart from the unsubscribe and tracking tokens made with the same secret. */
const PURPOSE = 'mailora bounce address v1';

function signature(secret: string, recipientId: number, address: string): string {
  return createHmac('sha256', secret)
    .update(`${PURPOSE}\n${recipientId}\n${address.toLowerCase()}`)
    .digest('hex')
    .slice(0, SIGNATURE_HEX);
}

function split(base: string): { local: string; domain: string } {
  const at = base.lastIndexOf('@');
  return { local: base.slice(0, at), domain: base.slice(at + 1) };
}

/** The envelope sender for one recipient's message. */
export function bounceReturnPath(
  base: string,
  secret: string,
  recipientId: number,
  address: string,
): string {
  const { local, domain } = split(base);
  return `${local}+${recipientId}.${signature(secret, recipientId, address)}@${domain}`;
}

export interface BounceToken {
  recipientId: number;
  signature: string;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The token in the first of `addresses` (a report's To, Delivered-To and
 * similar headers, in any form) that is the bounce address with one. Null
 * when none is.
 */
export function readBounceToken(base: string, addresses: string[]): BounceToken | null {
  const { local, domain } = split(base);
  const pattern = new RegExp(
    `(?:^|[^a-z0-9.!#$%&'*+/=?^_\`{|}~-])${escape(local)}\\+(\\d{1,15})\\.([0-9a-f]{${SIGNATURE_HEX}})@${escape(domain)}(?![a-z0-9.-])`,
    'i',
  );
  for (const candidate of addresses.slice(0, 20)) {
    const match = pattern.exec(candidate.slice(0, 2000));
    if (!match) continue;
    const recipientId = Number(match[1]);
    if (!Number.isSafeInteger(recipientId) || recipientId <= 0) continue;
    return { recipientId, signature: match[2]!.toLowerCase() };
  }
  return null;
}

/** Whether the token was made for this recipient and address. */
export function verifyBounceToken(secret: string, token: BounceToken, address: string): boolean {
  const expected = Buffer.from(signature(secret, token.recipientId, address));
  const given = Buffer.from(token.signature);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
