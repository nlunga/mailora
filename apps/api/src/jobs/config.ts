import { z } from 'zod';
import type { MailTransportConfig } from '../mail/mailer.js';

const workerEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.url(),
  /** Connections for job handlers' own queries. */
  WORKER_DB_POOL_MAX: z.coerce.number().int().min(1).max(50).default(3),
  /** Connections pg-boss uses for polling, maintenance and scheduling. */
  WORKER_QUEUE_POOL_MAX: z.coerce.number().int().min(1).max(20).default(2),
  DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(100).default(60_000),
  /** How often idle workers poll for new jobs. */
  WORKER_POLL_INTERVAL_SECONDS: z.coerce.number().min(0.5).max(60).default(2),
  /** Seconds to let running jobs finish on SIGTERM before forcing exit. */
  WORKER_SHUTDOWN_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(600).default(30),
  /** Public origin of the web app; used to build links in emails. */
  APP_ORIGIN: z.url(),
  /** `smtp` sends; `log` prints messages instead (refused in production). */
  MAIL_TRANSPORT: z.enum(['smtp', 'log']).default('smtp'),
  MAIL_FROM: z.string().min(3).default('Mailora <no-reply@localhost>'),
  /** Required in production; defaults to a local catcher (MailHog/Mailpit) otherwise. */
  SMTP_HOST: z.string().min(1).optional(),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(1025),
  /** true = implicit TLS (port 465). STARTTLS is used automatically when offered. */
  SMTP_SECURE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
});

export type WorkerConfig = z.infer<typeof workerEnvSchema>;

export function loadWorkerConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const parsed = workerEnvSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid worker configuration:\n  ${problems.join('\n  ')}`);
  }
  if (parsed.data.NODE_ENV === 'production') {
    const problems: string[] = [];
    if (parsed.data.MAIL_TRANSPORT === 'log') problems.push('MAIL_TRANSPORT=log is not allowed');
    if (parsed.data.MAIL_TRANSPORT === 'smtp' && !parsed.data.SMTP_HOST) {
      problems.push('SMTP_HOST must be set');
    }
    // Emailed links carry one-time tokens; they must not travel over plain HTTP.
    if (new URL(parsed.data.APP_ORIGIN).protocol !== 'https:') {
      problems.push('APP_ORIGIN must use https');
    }
    if (problems.length > 0) {
      throw new Error(`Invalid worker configuration:\n  ${problems.join('\n  ')}`);
    }
  }
  return parsed.data;
}

export function mailTransportConfig(config: WorkerConfig): MailTransportConfig {
  if (config.MAIL_TRANSPORT === 'log') return { kind: 'log', from: config.MAIL_FROM };
  return {
    kind: 'smtp',
    from: config.MAIL_FROM,
    host: config.SMTP_HOST ?? '127.0.0.1',
    port: config.SMTP_PORT,
    secure: config.SMTP_SECURE,
    // Production refuses to send if STARTTLS is not available, so a network
    // attacker cannot strip encryption and read tokens in transit.
    requireTLS: config.NODE_ENV === 'production' && !config.SMTP_SECURE,
    user: config.SMTP_USER,
    password: config.SMTP_PASSWORD,
  };
}
