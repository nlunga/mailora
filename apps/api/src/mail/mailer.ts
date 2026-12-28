import nodemailer from 'nodemailer';
import type { Logger } from 'pino';
import type { SESv2Client } from '@aws-sdk/client-sesv2';

export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface Mailer {
  send(email: OutgoingEmail): Promise<{ messageId: string }>;
  close(): void;
}

export type MailTransportConfig =
  | {
      kind: 'smtp';
      from: string;
      host: string;
      port: number;
      secure: boolean;
      /** Fail rather than send in plain text when the server lacks STARTTLS. */
      requireTLS?: boolean;
      user?: string;
      password?: string;
    }
  | {
      /** The Amazon SES API (ADR-0036); credentials from the AWS environment or role. */
      kind: 'ses';
      from: string;
      region: string;
      configurationSet?: string;
    }
  | { kind: 'log'; from: string };

export interface MailerOptions {
  /** Tests stand in for SES. */
  sesClient?: Pick<SESv2Client, 'send'>;
}

/**
 * Platform (transactional) email: verification, password reset, invitations.
 * SMTP works with MailHog/Mailpit locally and with Postmark, Mailgun,
 * SendGrid or SES SMTP endpoints in production; `ses` uses the SES API
 * instead (ADR-0036), with the same AWS identity as campaign delivery and no
 * SMTP credentials. Campaign delivery uses its own provider adapters.
 */
export function createMailer(
  config: MailTransportConfig,
  logger: Logger,
  options: MailerOptions = {},
): Mailer {
  if (config.kind === 'log') {
    // Development only (config refuses it in production): prints the message,
    // including its links, instead of sending it.
    return {
      async send(email) {
        logger.info(
          { to: email.to, subject: email.subject, text: email.text },
          'email not sent (MAIL_TRANSPORT=log)',
        );
        return { messageId: `log-${Date.now()}` };
      },
      close() {},
    };
  }

  if (config.kind === 'ses') return sesMailer(config, options);

  const transport = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    requireTLS: config.requireTLS ?? false,
    auth: config.user ? { user: config.user, pass: config.password ?? '' } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
    pool: true,
    maxConnections: 2,
  });

  return {
    async send(email) {
      const info = await transport.sendMail({
        from: config.from,
        to: email.to,
        subject: email.subject,
        text: email.text,
        html: email.html,
        headers: { 'Auto-Submitted': 'auto-generated' },
      });
      if (info.rejected.length > 0) {
        throw new Error('SMTP server rejected the recipient');
      }
      return { messageId: info.messageId };
    },
    close: () => transport.close(),
  };
}

type SendMail = (message: object) => Promise<{ response?: string; messageId?: string }>;

/**
 * SES through nodemailer's SES transport (raw MIME, so the message is built
 * exactly as with SMTP). The SDK is loaded on first use: installations that
 * do not use SES never load it.
 */
function sesMailer(
  config: Extract<MailTransportConfig, { kind: 'ses' }>,
  options: MailerOptions,
): Mailer {
  let transport: Promise<{ sendMail: SendMail; close(): void }> | null = null;
  const load = () =>
    (transport ??= (async () => {
      const { SESv2Client, SendEmailCommand } = await import('@aws-sdk/client-sesv2');
      // A hung request would hold a worker slot: bound connecting and waiting;
      // the job's own retry covers a failure.
      const sesClient =
        options.sesClient ??
        new SESv2Client({
          region: config.region,
          maxAttempts: 1,
          requestHandler: { connectionTimeout: 5_000, requestTimeout: 30_000 },
        });
      const create = nodemailer.createTransport as (options: object) => {
        sendMail: SendMail;
        close(): void;
      };
      return create({ SES: { sesClient, SendEmailCommand } });
    })().catch((err: unknown) => {
      // Not cached: the next send tries to load again.
      transport = null;
      throw err;
    }));
  return {
    async send(email) {
      const t = await load();
      const info = await t.sendMail({
        from: config.from,
        to: email.to,
        subject: email.subject,
        text: email.text,
        html: email.html,
        headers: { 'Auto-Submitted': 'auto-generated' },
        ...(config.configurationSet
          ? { ses: { ConfigurationSetName: config.configurationSet } }
          : {}),
      });
      // SES's own message id.
      return { messageId: info.response ?? info.messageId ?? '' };
    },
    close() {
      void transport?.then((t) => t.close()).catch(() => {});
    },
  };
}
