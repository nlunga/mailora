/**
 * Bounce reports read from a mailbox (ADR-0031): delivery status
 * notifications (RFC 3464, and RFC 6533's UTF-8 form), turned into the same
 * events SES sends, so one path applies them (`applyProviderEvent`).
 *
 * Only a report of a failed delivery to exactly one recipient is used (Mailora
 * sends each message to one address). A delayed delivery is not a bounce: the
 * receiving server is still trying.
 */
import type { SesEvent } from './sns.js';
import { address } from './sns.js';

export interface DeliveryStatusRecipient {
  /**
   * Original-Recipient (the address the sender used, the one signed) and
   * Final-Recipient (after any forwarding), normalised and de-duplicated
   * (AUD-534). Either may verify the report.
   */
  addresses: string[];
  action: string | null;
  /** Like 5.1.1; null when absent or malformed. */
  status: string | null;
  /** When the reporting server last tried this recipient. */
  lastAttempt: Date | null;
}

export interface DeliveryStatus {
  recipients: DeliveryStatusRecipient[];
}

const MAX_TEXT = 64 * 1024;
const MAX_RECIPIENTS = 50;

/** Header-style fields, unfolded; names lower-cased; the first value of each name kept. */
function fields(block: string): Map<string, string> {
  const out = new Map<string, string>();
  const unfolded = block.replace(/\r?\n[ \t]+/g, ' ');
  for (const line of unfolded.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    if (out.has(name)) continue;
    out.set(
      name,
      line
        .slice(colon + 1)
        .trim()
        .slice(0, 1000),
    );
  }
  return out;
}

/** `rfc822; ann@example.org (comment)` → the address; other address types → null. */
function typedAddress(value: string | undefined): string | null {
  if (!value) return null;
  const semi = value.indexOf(';');
  if (semi < 0) return null;
  const type = value.slice(0, semi).trim().toLowerCase();
  // utf-8 (RFC 6533) addresses are checked like any other.
  if (type !== 'rfc822' && type !== 'utf-8') return null;
  const bare = value
    .slice(semi + 1)
    .replace(/\([^()]{0,200}\)/g, ' ')
    .trim()
    .replace(/^"(.*)"$/, '$1');
  return address(bare);
}

function date(value: string | undefined): Date | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

const isRecipientBlock = (f: Map<string, string>) =>
  f.has('final-recipient') || f.has('original-recipient');

/** Parse the text of a message/delivery-status part. */
export function parseDeliveryStatus(text: string): DeliveryStatus {
  const blocks = text
    .slice(0, MAX_TEXT)
    .split(/\r?\n[ \t]*\r?\n/)
    .map((b) => b.trim())
    .filter(Boolean)
    .slice(0, MAX_RECIPIENTS + 1)
    .map(fields);
  // The per-message block comes first; some servers leave it out (AUD-533).
  const recipients = blocks.filter(isRecipientBlock).map((f) => {
    const status = /^([245])\.(\d{1,3})\.(\d{1,3})\b/.exec(f.get('status') ?? '');
    const addresses = [
      typedAddress(f.get('original-recipient')),
      typedAddress(f.get('final-recipient')),
    ].filter((a): a is string => a !== null);
    return {
      addresses: [...new Set(addresses)],
      action: (f.get('action') ?? '').toLowerCase().split(/\s/)[0] || null,
      status: status ? `${status[1]}.${status[2]}.${status[3]}` : null,
      lastAttempt: date(f.get('last-attempt-date')),
    };
  });
  return { recipients };
}

/** Subtypes that are not evidence about the address: never hard, not counted (ADR-0030). */
export const NOT_ABOUT_THE_ADDRESS = 'SenderOrRouting';

/**
 * The kind of bounce an enhanced status code means, named as SES names them
 * so the rest of Mailora treats both alike. Only codes about the recipient's
 * address or mailbox are hard. A refusal of the message (its content, its
 * size, a policy), of the sender (x.1.7, x.1.8: the bounce domain), or trouble
 * on the way (x.3 system, x.4 network and routing, x.5 protocol: a domain down
 * past the relay's retry time) is soft, and only the latter counts towards
 * the soft-bounce limit (AUD-531).
 */
export function classifyStatus(status: string): {
  bounceType: 'Permanent' | 'Transient';
  bounceSubType: string;
} {
  const [klass, subject, detail] = status.split('.').map(Number);
  const soft = (bounceSubType: string) => ({ bounceType: 'Transient' as const, bounceSubType });
  if (subject === 3 && detail === 4) return soft('MessageTooLarge');
  if (subject === 6 || subject === 7) return soft('ContentRejected');
  if (subject === 1 && (detail === 7 || detail === 8)) return soft(NOT_ABOUT_THE_ADDRESS);
  if (subject === 5) return soft(NOT_ABOUT_THE_ADDRESS);
  if (subject === 2 && detail === 2) return soft('MailboxFull');
  if (klass === 4 || subject === 3 || subject === 4) return soft('General');
  if (subject === 1) return { bounceType: 'Permanent', bounceSubType: 'NoEmail' };
  return { bounceType: 'Permanent', bounceSubType: 'General' };
}

const NOT_FAILED = new Set(['delayed', 'delivered', 'relayed', 'expanded']);

export type ReportReading =
  /** A failed delivery to one recipient: `event.recipient` is set once one of `addresses` is verified. */
  | { kind: 'bounce'; event: SesEvent; addresses: string[] }
  /** Only delays and successes: nothing to apply. */
  | { kind: 'no-failure' }
  /** Not understood: kept for a person, never deleted (AUD-533). */
  | { kind: 'unreadable' };

/** What a report says, for the single recipient Mailora mails per message. */
export function readReport(report: DeliveryStatus): ReportReading {
  const { recipients } = report;
  if (recipients.length === 0) return { kind: 'unreadable' };
  if (recipients.every((r) => r.action !== null && NOT_FAILED.has(r.action))) {
    return { kind: 'no-failure' };
  }
  const [one] = recipients;
  if (
    recipients.length !== 1 ||
    !one ||
    one.action !== 'failed' ||
    !one.status ||
    one.status.startsWith('2') ||
    one.addresses.length === 0
  ) {
    return { kind: 'unreadable' };
  }
  const { bounceType, bounceSubType } = classifyStatus(one.status);
  const at = one.lastAttempt && one.lastAttempt.getTime() <= Date.now() ? one.lastAttempt : null;
  return {
    kind: 'bounce',
    addresses: one.addresses,
    event: {
      type: 'Bounce',
      messageIds: [],
      recipient: null,
      bounceType,
      bounceSubType,
      complaintFeedbackType: null,
      timestamp: at,
      sentAt: null,
    },
  };
}

/** A part of a message's MIME structure, as the IMAP server describes it. */
export interface MimeNode {
  part?: string;
  type: string;
  size?: number;
  childNodes?: MimeNode[];
}

const STATUS_TYPES = new Set(['message/delivery-status', 'message/global-delivery-status']);

/**
 * The part id of the delivery status inside a multipart/report message; null
 * when there is none. Walks a bounded part of the tree.
 */
export function deliveryStatusPart(root: MimeNode): string | null {
  if (root.type.toLowerCase() !== 'multipart/report') return null;
  let seen = 0;
  const walk = (node: MimeNode, depth: number): string | null => {
    seen += 1;
    if (seen > 100 || depth > 4) return null;
    if (STATUS_TYPES.has(node.type.toLowerCase())) return node.part ?? null;
    for (const child of node.childNodes ?? []) {
      const found = walk(child, depth + 1);
      if (found) return found;
    }
    return null;
  };
  return walk(root, 0);
}
