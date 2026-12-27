/**
 * Delivery provider adapters (ADR-0010). Campaign email goes through one
 * provider configured for the installation: SMTP (any provider's SMTP relay,
 * or a local catcher in development) or Amazon SES through its v2 API.
 *
 * `send` never throws for a provider error: it classifies the outcome so the
 * delivery job can decide what to do, and keeps only a short code, because
 * provider replies can quote the recipient's address.
 *
 * - `refused`: the provider will not send this message (retrying will not help).
 * - `temporary`: not sent, try again later (a 4xx reply, or the connection
 *   failed before the message was handed over).
 * - `throttled`: not sent because we are sending too fast: slow down and try
 *   again, without counting it against the recipient.
 * - `unknown`: the message may or may not have been accepted (the connection
 *   broke or timed out after it was handed over, or the provider failed while
 *   processing it). Sending is at most once, so it is never retried.
 * - `systemic`: the provider refuses everything until someone fixes the
 *   configuration (credentials, sender identity, paused account). Delivery
 *   pauses the campaign rather than failing every recipient.
 *
 * Relay rejections are never treated as bounces: a relay's 5xx is usually its
 * own policy, not proof the mailbox does not exist. Bounces come from the
 * provider's events (webhooks), which say which kind they are.
 */
import nodemailer from 'nodemailer';
import { normaliseMessageId } from './message-id.js';

export interface DeliveryMessage {
  from: { name: string; address: string };
  replyTo?: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
  /**
   * The sending domain's DKIM key. The SMTP adapter signs with it; SES signs
   * itself with the same key (registered as bring-your-own DKIM).
   */
  dkim?: { domainName: string; keySelector: string; privateKey: string };
  /**
   * The envelope sender (Return-Path): a signed bounce address, so bounce
   * reports reach the bounce mailbox (ADR-0031). The SMTP adapter only; absent,
   * the From address is used.
   */
  returnPath?: string;
}

export type SendOutcome =
  /** `messageId` is null when the provider gave none (its events cannot be matched). */
  | { ok: true; messageId: string | null }
  | {
      ok: false;
      kind: 'refused' | 'temporary' | 'throttled' | 'unknown' | 'systemic';
      code: string;
    };

export interface DeliveryProvider {
  readonly name: 'smtp' | 'ses' | 'memory';
  send(message: DeliveryMessage): Promise<SendOutcome>;
  close(): void;
}

export type DeliveryProviderConfig =
  | {
      kind: 'smtp';
      host: string;
      port: number;
      secure: boolean;
      requireTLS: boolean;
      user?: string;
      password?: string;
      maxConnections: number;
    }
  | { kind: 'ses'; region: string; configurationSet?: string };

/** Failures that happen before a connection to the server exists: nothing was handed over. */
const NOT_CONNECTED_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EADDRNOTAVAIL',
]);
/** nodemailer timeouts during connection setup (before any message is sent). */
const SETUP_TIMEOUTS = new Set(['CONNECT_TIMEOUT', 'GREETING_TIMEOUT', 'UPGRADE_TIMEOUT']);

interface SmtpLikeError {
  code?: string;
  originalCode?: string;
  timeoutType?: string;
  responseCode?: number;
  response?: string;
  command?: string;
}

/** Enhanced status 4.7.x (RFC 3463 security/policy) is how relays say "slow down". */
const THROTTLE_STATUS = /^\d{3}[ -]4\.7\.\d{1,3}\b/;

/** Classify a nodemailer SMTP error. Exported for tests. */
export function classifySmtpError(err: unknown): Exclude<SendOutcome, { ok: true }> {
  const e = (typeof err === 'object' && err !== null ? err : {}) as SmtpLikeError;
  const code = typeof e.code === 'string' ? e.code : 'EUNKNOWN';
  const status = typeof e.responseCode === 'number' ? e.responseCode : null;
  const command = typeof e.command === 'string' ? e.command.toUpperCase() : '';
  if (code === 'EAUTH' || code === 'ETLS' || code === 'ENOAUTH') {
    return { ok: false, kind: 'systemic', code: `smtp_${code.toLowerCase()}` };
  }
  // The server replied, so we know the message was not accepted.
  if (status !== null && status >= 400 && status < 500) {
    const response = typeof e.response === 'string' ? e.response : '';
    if (status === 421 || THROTTLE_STATUS.test(response)) {
      return { ok: false, kind: 'throttled', code: `smtp_${status}` };
    }
    return { ok: false, kind: 'temporary', code: `smtp_${status}` };
  }
  if (status !== null && status >= 500) {
    // The sender or the session itself refused: every message would fail.
    if (command.startsWith('MAIL') || command.startsWith('AUTH') || command === 'CONN') {
      return { ok: false, kind: 'systemic', code: `smtp_${status}` };
    }
    return { ok: false, kind: 'refused', code: `smtp_${status}` };
  }
  // No reply. Only failures that happen before a session exists are safe to
  // retry; nodemailer reports mid-session socket errors and timeouts (which
  // can come after the message was transmitted) the same way at any stage.
  const original = typeof e.originalCode === 'string' ? e.originalCode : '';
  if (
    code === 'EDNS' ||
    NOT_CONNECTED_CODES.has(code) ||
    NOT_CONNECTED_CODES.has(original) ||
    (code === 'ETIMEDOUT' && SETUP_TIMEOUTS.has(e.timeoutType ?? ''))
  ) {
    return { ok: false, kind: 'temporary', code: `smtp_${(original || code).toLowerCase()}` };
  }
  return { ok: false, kind: 'unknown', code: `smtp_${code.toLowerCase()}`.slice(0, 60) };
}

const SES_SYSTEMIC = new Set([
  'AccessDeniedException',
  'AccountSuspendedException',
  'SendingPausedException',
  'MailFromDomainNotVerifiedException',
  'NotFoundException',
  'UnrecognizedClientException',
  'InvalidClientTokenId',
  'InvalidSignatureException',
  'ExpiredTokenException',
  'CredentialsProviderError',
  // Daily quota used up: nothing more goes until it resets or is raised.
  'LimitExceededException',
]);
/** SES refused the request before doing anything with it: retry more slowly. */
const SES_THROTTLED = new Set(['ThrottlingException', 'TooManyRequestsException', 'Throttling']);

/** Classify an AWS SDK (SES v2) error. Exported for tests. */
export function classifySesError(err: unknown): Exclude<SendOutcome, { ok: true }> {
  const e = (typeof err === 'object' && err !== null ? err : {}) as {
    name?: string;
    code?: string;
    message?: string;
    $metadata?: { httpStatusCode?: number };
  };
  const name = typeof e.name === 'string' ? e.name : '';
  const code = `ses_${name || 'unknown'}`.slice(0, 60);
  if (SES_SYSTEMIC.has(name)) return { ok: false, kind: 'systemic', code };
  if (SES_THROTTLED.has(name)) return { ok: false, kind: 'throttled', code };
  if (name === 'MessageRejected') {
    // An unverified sender (or, in the sandbox, recipient) identity: the
    // configuration, not this recipient. The message text is checked, never kept.
    if (/not verified/i.test(e.message ?? '')) {
      return { ok: false, kind: 'systemic', code: 'ses_identity_not_verified' };
    }
    return { ok: false, kind: 'refused', code };
  }
  if (name === 'BadRequestException') return { ok: false, kind: 'refused', code };
  // No connection was ever made: nothing reached SES.
  const errno = typeof e.code === 'string' ? e.code : '';
  if (NOT_CONNECTED_CODES.has(errno)) {
    return { ok: false, kind: 'temporary', code: `ses_${errno.toLowerCase()}` };
  }
  // Timeouts, 5xx and anything unexpected: SES may already have accepted the
  // message, and has no idempotency key.
  return { ok: false, kind: 'unknown', code };
}

function mailOptions(message: DeliveryMessage) {
  return {
    from: { name: message.from.name, address: message.from.address },
    to: message.to,
    replyTo: message.replyTo || undefined,
    subject: message.subject,
    html: message.html,
    text: message.text,
    headers: message.headers,
  };
}

/** The part of a nodemailer transport the adapters use. */
interface MailSender {
  sendMail(options: object): Promise<unknown>;
  close(): void;
}

interface SentInfo {
  messageId?: string;
  response?: string;
  rejected?: unknown[];
}

function nodemailerProvider(
  name: 'smtp' | 'ses',
  transport: MailSender,
  classify: (err: unknown) => Exclude<SendOutcome, { ok: true }>,
  idOf: (info: SentInfo) => string | undefined,
  extra: Record<string, unknown> = {},
): DeliveryProvider {
  return {
    name,
    async send(message) {
      try {
        // Only the relay needs Mailora's signature; SES signs with the same key.
        const dkim = name === 'smtp' && message.dkim ? { dkim: message.dkim } : {};
        const envelope =
          name === 'smtp' && message.returnPath
            ? { envelope: { from: message.returnPath, to: message.to } }
            : {};
        const info = (await transport.sendMail({
          ...mailOptions(message),
          ...dkim,
          ...envelope,
          ...extra,
        })) as SentInfo;
        if (Array.isArray(info.rejected) && info.rejected.length > 0) {
          return { ok: false, kind: 'refused', code: `${name}_rejected` };
        }
        return { ok: true, messageId: normaliseMessageId(idOf(info)) };
      } catch (err) {
        return classify(err);
      }
    },
    close: () => transport.close(),
  };
}

/** The part of the SES v2 client the adapter calls: injectable so tests need no AWS (AUD-183). */
export interface SesClientLike {
  send(command: unknown): Promise<unknown>;
}

export async function createDeliveryProvider(
  config: DeliveryProviderConfig,
  options: { sesClient?: SesClientLike } = {},
): Promise<DeliveryProvider> {
  if (config.kind === 'smtp') {
    const transport = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      requireTLS: config.requireTLS,
      auth: config.user ? { user: config.user, pass: config.password ?? '' } : undefined,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 30_000,
      pool: true,
      maxConnections: config.maxConnections,
    });
    // The Message-ID header nodemailer generated: SES-style events quote it
    // back in `commonHeaders.messageId`.
    return nodemailerProvider('smtp', transport, classifySmtpError, (info) => info.messageId);
  }
  // Loaded only when SES is configured, so other installations do not pay for it.
  const { SESv2Client, SendEmailCommand } = await import('@aws-sdk/client-sesv2');
  // A hung request would hold the only delivery slot: bound connecting and waiting.
  const sesClient =
    options.sesClient ??
    new SESv2Client({
      region: config.region,
      maxAttempts: 1,
      requestHandler: { connectionTimeout: 5_000, requestTimeout: 30_000 },
    });
  // nodemailer's SES option type is stricter than the SDK client's own type
  // (its `region` is also a plain string there); the shape is the documented one.
  const createSesTransport = nodemailer.createTransport as (options: object) => MailSender;
  const transport = createSesTransport({ SES: { sesClient, SendEmailCommand } });
  // SES's own message id: its events name the message by it.
  return nodemailerProvider(
    'ses',
    transport,
    classifySesError,
    (info) => info.response,
    config.configurationSet ? { ses: { ConfigurationSetName: config.configurationSet } } : {},
  );
}

/**
 * In-memory provider for tests: records messages and answers with scripted
 * outcomes (by recipient), or accepts everything.
 */
export function createMemoryProvider(
  script: (message: DeliveryMessage, index: number) => SendOutcome | Promise<SendOutcome> = (
    _m,
    i,
  ) => ({ ok: true, messageId: `memory-${i}-${Date.now()}` }),
): DeliveryProvider & { sent: DeliveryMessage[]; attempts: DeliveryMessage[] } {
  const sent: DeliveryMessage[] = [];
  const attempts: DeliveryMessage[] = [];
  return {
    name: 'memory',
    sent,
    attempts,
    async send(message) {
      const index = attempts.length;
      attempts.push(message);
      const outcome = await script(message, index);
      if (outcome.ok) sent.push(message);
      return outcome;
    },
    close() {},
  };
}
