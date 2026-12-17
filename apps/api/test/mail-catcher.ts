import { SMTPServer } from 'smtp-server';
import { simpleParser } from 'mailparser';
import type { AddressInfo } from 'node:net';

export interface CaughtEmail {
  to: string;
  from: string;
  subject: string;
  text: string;
  html: string;
}

/**
 * A real SMTP server on a random local port that keeps every message it
 * receives, so tests exercise the genuine nodemailer → SMTP path.
 */
export class MailCatcher {
  readonly messages: CaughtEmail[] = [];
  private server: SMTPServer;
  port = 0;

  constructor() {
    this.server = new SMTPServer({
      authOptional: true,
      disabledCommands: ['STARTTLS', 'AUTH'],
      logger: false,
      onData: (stream, _session, callback) => {
        simpleParser(stream)
          .then((mail) => {
            const to = Array.isArray(mail.to) ? mail.to[0] : mail.to;
            this.messages.push({
              to: to?.value[0]?.address ?? '',
              from: mail.from?.value[0]?.address ?? '',
              subject: mail.subject ?? '',
              text: mail.text ?? '',
              html: typeof mail.html === 'string' ? mail.html : '',
            });
            callback();
          })
          .catch(callback);
      },
    });
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.port = (this.server.server.address() as AddressInfo).port;
  }

  stop(): Promise<void> {
    return new Promise((resolve) => this.server.close(() => resolve()));
  }

  clear(): void {
    this.messages.length = 0;
  }

  /** Wait for a message matching `predicate` (default: any to `to`). */
  async waitFor(
    to: string,
    predicate: (m: CaughtEmail) => boolean = () => true,
    timeoutMs = 15_000,
  ) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = this.messages.find((m) => m.to === to && predicate(m));
      if (found) return found;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`No email to ${to} within ${timeoutMs} ms (got ${this.messages.length} total)`);
  }
}

/** Extract the `token` query parameter from the first link to `path` in an email. */
