/**
 * The bounce mailbox (ADR-0031): with an SMTP relay, bounce reports come back
 * to a signed bounce address. Every few minutes the worker reads that mailbox
 * over IMAP and applies each verified report as SES events are applied.
 *
 * - A report is used only if it reaches the bounce address with a token, and
 *   the token was signed for the recipient row and an address the report
 *   says failed (`bounce-address.ts`).
 * - Reports are deleted once applied or already known, as are reports of
 *   delays and successes. Anything else (an auto-reply, a person's message,
 *   a report that is not understood or fails verification, one about a send
 *   Mailora does not have) is kept and marked with the `$MailoraSkipped`
 *   keyword, so a person reading the mailbox changes nothing (AUD-535).
 * - A message whose handling fails is marked `$MailoraRetry` and the poll
 *   stops; failing again, it is skipped, so one bad message cannot hold up
 *   the rest (AUD-536).
 */
import { ImapFlow } from 'imapflow';
import type { Database } from '../db/client.js';
import { readBounceToken, verifyBounceToken } from '../delivery/bounce-address.js';
import {
  deliveryStatusPart,
  parseDeliveryStatus,
  readReport,
  type MimeNode,
} from '../delivery/dsn.js';
import { applyProviderEvent } from '../delivery/events.js';

export interface MailboxMessage {
  size: number;
  /** Values of the headers a report's addressee may be in (To, Delivered-To and similar). */
  addresses: string[];
  structure: MimeNode;
  /** Its handling failed once before. */
  retried: boolean;
}

/** The part of an IMAP mailbox the job uses: injectable, so tests need no server. */
export interface BounceMailbox {
  /** UIDs of messages neither deleted nor skipped, oldest first. */
  pending(): Promise<number[]>;
  message(uid: number): Promise<MailboxMessage | null>;
  /** The decoded text of one part, at most `maxBytes`. */
  part(uid: number, part: string, maxBytes: number): Promise<string | null>;
  /** Kept for a person, never looked at again. */
  skip(uid: number): Promise<void>;
  /** Its handling failed: noted, so a second failure skips it. */
  markRetry(uid: number): Promise<void>;
  remove(uid: number): Promise<void>;
  close(): Promise<void>;
}

export const BOUNCE_MAILBOX_LIMITS = {
  /** Messages handled per poll; the rest wait for the next. */
  perPoll: 200,
  /** Larger messages are not bounce reports worth reading. */
  maxMessageBytes: 1024 * 1024,
  maxStatusBytes: 64 * 1024,
  /** A poll stops taking messages after this long (the job expires at 10 minutes). */
  budgetMs: 4 * 60_000,
} as const;

export interface BounceMailboxDeps {
  db: Database;
  open: () => Promise<BounceMailbox>;
  /** The configured bounce address (without a token). */
  address: string;
  /** Signs and verifies bounce addresses (the unsubscribe secret). */
  secret: string;
  /** Aborted when the worker shuts down: stop taking messages. */
  signal?: AbortSignal;
  now?: () => number;
}

export interface BounceMailboxOutcome {
  read: number;
  applied: number;
  /** Reports already applied. */
  known: number;
  /** Reports of delays and successes. */
  nothingToApply: number;
  /** Not a bounce report to a signed bounce address: kept. */
  notReports: number;
  /** A report not understood, or about a send Mailora does not have: kept. */
  unreadable: number;
  /** A signed address whose signature matches none of the failed addresses: kept. */
  unverified: number;
  failed: number;
}

type Result = Exclude<keyof BounceMailboxOutcome, 'read' | 'failed'>;

export async function handleBounceMailboxPoll(
  deps: BounceMailboxDeps,
): Promise<BounceMailboxOutcome> {
  const now = deps.now ?? Date.now;
  const started = now();
  const outcome: BounceMailboxOutcome = {
    read: 0,
    applied: 0,
    known: 0,
    nothingToApply: 0,
    notReports: 0,
    unreadable: 0,
    unverified: 0,
    failed: 0,
  };
  const mailbox = await deps.open();
  try {
    const uids = (await mailbox.pending()).slice(0, BOUNCE_MAILBOX_LIMITS.perPoll);
    for (const uid of uids) {
      if (deps.signal?.aborted || now() - started > BOUNCE_MAILBOX_LIMITS.budgetMs) break;
      outcome.read += 1;
      const message = await mailbox.message(uid);
      try {
        outcome[await handleOne(deps, mailbox, uid, message)] += 1;
      } catch {
        outcome.failed += 1;
        if (message?.retried) {
          await mailbox.skip(uid);
          continue;
        }
        // Perhaps the database is briefly unavailable: try again at the next poll.
        await mailbox.markRetry(uid);
        break;
      }
    }
  } finally {
    await mailbox.close();
  }
  return outcome;
}

async function handleOne(
  deps: BounceMailboxDeps,
  mailbox: BounceMailbox,
  uid: number,
  message: MailboxMessage | null,
): Promise<Result> {
  const keep = async (result: Result) => {
    await mailbox.skip(uid);
    return result;
  };
  const drop = async (result: Result) => {
    await mailbox.remove(uid);
    return result;
  };
  if (!message || message.size > BOUNCE_MAILBOX_LIMITS.maxMessageBytes) return keep('notReports');
  const part = deliveryStatusPart(message.structure);
  const token = part ? readBounceToken(deps.address, message.addresses) : null;
  if (!part || !token) return keep('notReports');
  const text = await mailbox.part(uid, part, BOUNCE_MAILBOX_LIMITS.maxStatusBytes);
  const reading = readReport(parseDeliveryStatus(text ?? ''));
  if (reading.kind === 'no-failure') return drop('nothingToApply');
  if (reading.kind === 'unreadable') return keep('unreadable');
  // The address the message went to: the one the token was signed for (AUD-534).
  const mailed = reading.addresses.find((a) => verifyBounceToken(deps.secret, token, a));
  if (!mailed) return keep('unverified');
  const applied = await applyProviderEvent(
    deps.db,
    { ...reading.event, recipient: mailed },
    token.recipientId,
  );
  if (applied === 'applied') return drop('applied');
  if (applied === 'duplicate') return drop('known');
  // Not (yet) a sent recipient: kept rather than lost (AUD-541).
  return keep('unreadable');
}

/** `imaps://user:password@host[:port][/mailbox]`; `imap://` (no TLS) outside production only. */
export function bounceMailboxUrl(value: string): {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  password: string;
  mailbox: string;
} {
  const url = new URL(value);
  const secure = url.protocol === 'imaps:';
  return {
    host: url.hostname,
    port: url.port ? Number(url.port) : secure ? 993 : 143,
    secure,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    mailbox: decodeURIComponent(url.pathname.replace(/^\//, '')) || 'INBOX',
  };
}

const ADDRESSEE_HEADERS = ['to', 'delivered-to', 'x-original-to', 'envelope-to', 'x-envelope-to'];
export const SKIPPED_KEYWORD = '$MailoraSkipped';
export const RETRY_KEYWORD = '$MailoraRetry';

/** Header values, unfolded, from a raw header block. */
export function headerValues(raw: Buffer | undefined): string[] {
  if (!raw) return [];
  return raw
    .toString('utf8')
    .slice(0, 16 * 1024)
    .replace(/\r?\n[ \t]+/g, ' ')
    .split(/\r?\n/)
    .filter((line) => line.includes(':'))
    .map((line) => line.slice(line.indexOf(':') + 1).trim())
    .filter(Boolean);
}

/** A stream's text, at most `maxBytes`. */
export async function readText(
  stream: AsyncIterable<Buffer | string>,
  maxBytes: number,
): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    chunks.push(buf);
    if (size >= maxBytes) break;
  }
  return Buffer.concat(chunks).subarray(0, maxBytes).toString('utf8');
}

/**
 * Opens the bounce mailbox over IMAP (TLS, certificate checked). `onError`
 * hears connection trouble the client reports outside a command: without a
 * listener, Node would end the worker (AUD-528).
 */
export function imapBounceMailbox(
  value: string,
  onError: (err: Error) => void,
): () => Promise<BounceMailbox> {
  const config = bounceMailboxUrl(value);
  return async () => {
    const client = new ImapFlow({
      host: config.host,
      port: config.port,
      secure: config.secure,
      auth: { user: config.user, pass: config.password },
      logger: false,
      disableAutoIdle: true,
      connectionTimeout: 30_000,
      greetingTimeout: 15_000,
      socketTimeout: 60_000,
      tls: { minVersion: 'TLSv1.2' },
    });
    client.on('error', onError);
    await client.connect();
    let lock: { release: () => void } | null = null;
    try {
      lock = await client.getMailboxLock(config.mailbox);
    } catch (err) {
      await client.logout().catch(() => {});
      throw err;
    }
    // Servers that refuse keywords of our own: \Seen marks skipped messages
    // instead, and a failing message is skipped at once.
    const flags = client.mailbox ? client.mailbox.permanentFlags : undefined;
    const keywords = Boolean(flags?.has('\\*'));
    const range = (uid: number) => String(uid);
    const flag = (uid: number, name: string) =>
      client.messageFlagsAdd(range(uid), [name], { uid: true }).then(() => {});
    return {
      async pending() {
        const found = await client.search(
          keywords
            ? { deleted: false, unKeyword: SKIPPED_KEYWORD }
            : { deleted: false, seen: false },
          { uid: true },
        );
        return Array.isArray(found) ? [...found].sort((a, b) => a - b) : [];
      },
      async message(uid) {
        const msg = await client.fetchOne(
          range(uid),
          { size: true, flags: true, bodyStructure: true, headers: ADDRESSEE_HEADERS },
          { uid: true },
        );
        if (!msg || !msg.bodyStructure) return null;
        return {
          size: msg.size ?? 0,
          addresses: headerValues(msg.headers),
          structure: msg.bodyStructure as MimeNode,
          retried: !keywords || Boolean(msg.flags?.has(RETRY_KEYWORD)),
        };
      },
      async part(uid, part, maxBytes) {
        const download = await client.download(range(uid), part, { uid: true, maxBytes });
        return download.content ? readText(download.content, maxBytes) : null;
      },
      skip: (uid) => flag(uid, keywords ? SKIPPED_KEYWORD : '\\Seen'),
      markRetry: (uid) => flag(uid, keywords ? RETRY_KEYWORD : '\\Seen'),
      async remove(uid) {
        await client.messageDelete(range(uid), { uid: true });
      },
      async close() {
        lock?.release();
        await client.logout().catch(() => {});
      },
    };
  };
}
