/**
 * Minimal types for the part of nodemailer 10 that Mailora uses. Declared
 * locally because @types/nodemailer targets an older major version.
 */
declare module 'nodemailer' {
  export interface SmtpTransportOptions {
    host: string;
    port: number;
    secure: boolean;
    requireTLS?: boolean;
    auth?: { user: string; pass: string };
    connectionTimeout?: number;
    greetingTimeout?: number;
    socketTimeout?: number;
    pool?: boolean;
    maxConnections?: number;
  }
  export interface MailMessage {
    from: string;
    to: string;
    subject: string;
    text: string;
    html: string;
    headers?: Record<string, string>;
  }
  export interface SentMessageInfo {
    messageId: string;
    accepted: Array<string | { address: string }>;
    rejected: Array<string | { address: string }>;
  }
  export interface Transporter {
    sendMail(message: MailMessage): Promise<SentMessageInfo>;
    verify(): Promise<true>;
    close(): void;
  }
  export function createTransport(options: SmtpTransportOptions): Transporter;
  const nodemailer: { createTransport: typeof createTransport };
  export default nodemailer;
}
