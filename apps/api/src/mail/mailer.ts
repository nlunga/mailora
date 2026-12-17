import nodemailer from 'nodemailer';
import type { Logger } from 'pino';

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
  | { kind: 'log'; from: string };

/**
 * Platform (transactional) email: verification, password reset, invitations.
 * SMTP works with MailHog/Mailpit locally and with SES, Postmark, Mailgun or
 * SendGrid SMTP endpoints in production. Campaign delivery will use dedicated
 * provider adapters (roadmap slice 13), not this mailer.
 */
export function createMailer(config: MailTransportConfig, logger: Logger): Mailer {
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
