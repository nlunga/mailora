import { z } from 'zod';
import {
  dataEncryptionKeySchema,
  emptyAsUnset,
  previousDataKeysSchema,
  billingEnvShape,
  imageStorageEnvShape,
  imageStorageProblems,
  liveEmailEnvShape,
  liveEmailProblems,
  billingProblems,
  productionSecretProblems,
  sendingDomainPolicySchema,
  socialIconBaseUrlSchema,
  spfIncludeSchema,
} from '../config.js';

/** An empty line in the env file (`SMTP_HOST=`) means unset, as with the API's settings. */
const unset = <T extends z.ZodType>(schema: T) => z.preprocess(emptyAsUnset, schema.optional());
/** SES's rule for configuration set names. */
const sesConfigurationSetName = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,64}$/, 'Use letters, digits, - and _ (at most 64)');
import type { DeliveryProviderConfig } from '../delivery/providers.js';
import { DEV_UNSUBSCRIBE_SECRET } from '../delivery/unsubscribe-token.js';
import type { MailTransportConfig } from '../mail/mailer.js';

const booleanFlag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');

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
  /**
   * `smtp` sends through an SMTP server; `ses` through the Amazon SES API
   * (ADR-0036, with `SES_REGION`); `log` prints messages instead (refused in
   * production).
   */
  MAIL_TRANSPORT: z.enum(['smtp', 'ses', 'log']).default('smtp'),
  /**
   * An SES configuration set for platform email only (ADR-0036); none by
   * default (SES then applies the sending identity's default set); never
   * the campaigns' set, whose events Mailora reads.
   */
  MAIL_SES_CONFIGURATION_SET: unset(sesConfigurationSetName),
  MAIL_FROM: z.string().min(3).default('Mailora <no-reply@localhost>'),
  /** Required in production; defaults to a local catcher (MailHog/Mailpit) otherwise. */
  SMTP_HOST: unset(z.string().min(1)),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(1025),
  /** true = implicit TLS (port 465). STARTTLS is used automatically when offered. */
  SMTP_SECURE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  SMTP_USER: unset(z.string()),
  SMTP_PASSWORD: unset(z.string()),

  // ---- Campaign delivery (ADR-0010) ----
  /** `smtp`: a provider's SMTP relay (a local catcher in development). `ses`: Amazon SES API. */
  DELIVERY_PROVIDER: z.enum(['smtp', 'ses']).default('smtp'),
  /** The file system the resource monitor reports on (ADR-0017). */
  MONITOR_DISK_PATH: z.string().min(1).default('/'),
  /** Required in production for `smtp`; defaults to a local catcher otherwise. */
  DELIVERY_SMTP_HOST: unset(z.string().min(1)),
  DELIVERY_SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(1025),
  DELIVERY_SMTP_SECURE: booleanFlag,
  DELIVERY_SMTP_USER: unset(z.string()),
  DELIVERY_SMTP_PASSWORD: unset(z.string()),
  /** Required for `ses`. Credentials come from the standard AWS environment or role. */
  SES_REGION: z
    .string()
    .regex(/^[a-z]{2}(-[a-z]+)+-\d$/, 'Use an AWS region such as eu-west-1')
    .optional(),
  /**
   * Bounces through an SMTP relay (ADR-0031): each message's envelope sender
   * becomes a signed form of this address (`local+token@domain`; the mailbox
   * must accept plus addresses), and the worker reads the bounce reports from
   * the mailbox at DELIVERY_BOUNCE_IMAP_URL. Set both, or neither.
   */
  DELIVERY_BOUNCE_ADDRESS: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z
      .email()
      .max(200)
      .refine((v) => !v.split('@')[0]!.includes('+'), 'Use an address without a + part')
      // The token adds up to 37 characters; a local part may have 64 (AUD-539).
      .refine((v) => v.split('@')[0]!.length <= 27, 'Use a local part of at most 27 characters')
      .optional(),
  ),
  /** `imaps://user:password@host[:port][/mailbox]` (mailbox INBOX by default). */
  DELIVERY_BOUNCE_IMAP_URL: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z
      .url({ protocol: /^imaps?$/ })
      // Never `new URL` on a value that may not parse: its error carries the
      // whole value, password included (AUD-529).
      .refine((v) => {
        if (!URL.canParse(v)) return false;
        const u = new URL(v);
        try {
          decodeURIComponent(u.username);
          decodeURIComponent(u.password);
          decodeURIComponent(u.pathname);
        } catch {
          return false;
        }
        return Boolean(u.hostname && u.username && u.password);
      }, 'Give the host, user and password: imaps://user:password@host/INBOX, with @ : / ? # % in them written %40 %3A %2F %3F %23 %25')
      .optional(),
  ),
  /** SES configuration set that publishes bounce and complaint events. */
  SES_CONFIGURATION_SET: unset(sesConfigurationSetName),
  /** Messages per second across all campaigns (keep within the provider's limit). */
  DELIVERY_RATE_PER_SECOND: z.coerce.number().min(0.1).max(500).default(10),
  /** Automation runs processed at once by each worker (ADR-0013). */
  AUTOMATION_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(2),
  /** How often each worker looks for automation steps that are due. */
  AUTOMATION_POLL_SECONDS: z.coerce.number().int().min(2).max(60).default(10),
  /** Messages in flight at once. */
  DELIVERY_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(4),
  /** Recipients claimed per batch. */
  DELIVERY_BATCH_SIZE: z.coerce.number().int().min(1).max(500).default(50),
  /** Signs unsubscribe links; the API must use the same value. At least 32 characters. */
  UNSUBSCRIBE_SECRET: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.string().min(32).default(DEV_UNSUBSCRIBE_SECRET),
  ),
  /** Base URL for social icons in emails (same setting as the API's). */
  EMAIL_SOCIAL_ICON_BASE_URL: socialIconBaseUrlSchema,
  /** Heap ceiling of the email render thread, in MB (see the API's config). */
  EMAIL_RENDER_MAX_HEAP_MB: z.coerce.number().int().min(64).max(2048).default(256),
  // ---- Sending domains (ADR-0011): same settings as the API's ----
  DATA_ENCRYPTION_KEY: dataEncryptionKeySchema,
  DATA_ENCRYPTION_KEY_PREVIOUS: previousDataKeysSchema,
  SENDING_DOMAIN_POLICY: sendingDomainPolicySchema,
  SENDING_SPF_INCLUDE: spfIncludeSchema,
  ...billingEnvShape,
  ...liveEmailEnvShape,
  // ---- Image storage (ADR-0022): same settings as the API's ----
  ...imageStorageEnvShape,
});

export type WorkerConfig = z.infer<typeof workerEnvSchema>;

export function loadWorkerConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const parsed = workerEnvSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid worker configuration:\n  ${problems.join('\n  ')}`);
  }
  const storageProblems = [...imageStorageProblems(parsed.data), ...liveEmailProblems(parsed.data)];
  if (parsed.data.STAGING_LIVE_EMAIL && parsed.data.MAIL_TRANSPORT === 'ses') {
    storageProblems.push('STAGING_LIVE_EMAIL needs MAIL_TRANSPORT=smtp (the mail catcher)');
  }
  // The usual server must be the catcher: with the relay there, email would be
  // real all the time, whatever the portal says, and go out twice (AUD-610).
  const relay = parsed.data.STAGING_LIVE_SMTP_HOST?.toLowerCase();
  if (parsed.data.STAGING_LIVE_EMAIL && relay) {
    for (const name of ['SMTP_HOST', 'DELIVERY_SMTP_HOST'] as const) {
      if (parsed.data[name]?.toLowerCase() === relay) {
        storageProblems.push(
          `${name} must be the mail catcher, not the same server as STAGING_LIVE_SMTP_HOST`,
        );
      }
    }
  }
  if (storageProblems.length > 0) {
    throw new Error(`Invalid worker configuration:\n  ${storageProblems.join('\n  ')}`);
  }
  if (parsed.data.NODE_ENV === 'production') {
    const problems: string[] = [];
    if (parsed.data.MAIL_TRANSPORT === 'log') problems.push('MAIL_TRANSPORT=log is not allowed');
    // The development default: SES refuses every message from it. (The local
    // production stack keeps it, with its own mail catcher over SMTP.)
    if (parsed.data.MAIL_TRANSPORT === 'ses' && /@localhost>?\s*$/i.test(parsed.data.MAIL_FROM)) {
      problems.push('MAIL_FROM must be an address at your own domain');
    }
    if (parsed.data.MAIL_TRANSPORT === 'smtp' && !parsed.data.SMTP_HOST) {
      problems.push('SMTP_HOST must be set');
    }
    problems.push(...productionSecretProblems(parsed.data));
    problems.push(...billingProblems(parsed.data));
    if (parsed.data.DELIVERY_PROVIDER === 'smtp' && !parsed.data.DELIVERY_SMTP_HOST) {
      problems.push('DELIVERY_SMTP_HOST must be set (or use DELIVERY_PROVIDER=ses)');
    }
    // The mailbox password and bounce reports must not travel in the clear.
    const imapUrl = parsed.data.DELIVERY_BOUNCE_IMAP_URL;
    if (imapUrl && new URL(imapUrl).protocol !== 'imaps:') {
      problems.push('DELIVERY_BOUNCE_IMAP_URL must use imaps');
    }
    // Emailed links carry one-time tokens; they must not travel over plain HTTP.
    if (new URL(parsed.data.APP_ORIGIN).protocol !== 'https:') {
      problems.push('APP_ORIGIN must use https');
    }
    if (problems.length > 0) {
      throw new Error(`Invalid worker configuration:\n  ${problems.join('\n  ')}`);
    }
  }
  const bounce = [parsed.data.DELIVERY_BOUNCE_ADDRESS, parsed.data.DELIVERY_BOUNCE_IMAP_URL];
  if (bounce.some(Boolean) && !bounce.every(Boolean)) {
    throw new Error(
      'Invalid worker configuration:\n  Set both DELIVERY_BOUNCE_ADDRESS and DELIVERY_BOUNCE_IMAP_URL, or neither',
    );
  }
  if (bounce.every(Boolean) && parsed.data.DELIVERY_PROVIDER !== 'smtp') {
    throw new Error(
      'Invalid worker configuration:\n  DELIVERY_BOUNCE_ADDRESS is for DELIVERY_PROVIDER=smtp (SES reports bounces itself)',
    );
  }
  if (parsed.data.DELIVERY_PROVIDER === 'ses' && !parsed.data.SES_REGION) {
    throw new Error(
      'Invalid worker configuration:\n  SES_REGION must be set for DELIVERY_PROVIDER=ses',
    );
  }
  if (parsed.data.MAIL_TRANSPORT === 'ses' && !parsed.data.SES_REGION) {
    throw new Error(
      'Invalid worker configuration:\n  SES_REGION must be set for MAIL_TRANSPORT=ses',
    );
  }
  if (
    parsed.data.MAIL_SES_CONFIGURATION_SET &&
    parsed.data.MAIL_SES_CONFIGURATION_SET === parsed.data.SES_CONFIGURATION_SET
  ) {
    throw new Error(
      "Invalid worker configuration:\n  MAIL_SES_CONFIGURATION_SET must not be the campaigns' SES_CONFIGURATION_SET (Mailora reads its events)",
    );
  }
  if (parsed.data.MAIL_SES_CONFIGURATION_SET && parsed.data.MAIL_TRANSPORT !== 'ses') {
    throw new Error(
      'Invalid worker configuration:\n  MAIL_SES_CONFIGURATION_SET is for MAIL_TRANSPORT=ses',
    );
  }
  return parsed.data;
}

export function mailTransportConfig(config: WorkerConfig): MailTransportConfig {
  if (config.MAIL_TRANSPORT === 'log') return { kind: 'log', from: config.MAIL_FROM };
  if (config.MAIL_TRANSPORT === 'ses') {
    return {
      kind: 'ses',
      from: config.MAIL_FROM,
      region: config.SES_REGION!,
      configurationSet: config.MAIL_SES_CONFIGURATION_SET,
    };
  }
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

/** The relay for a staging server's real copies (ADR-0038), or null when there is none. */
export function liveEmailRelayConfig(
  config: WorkerConfig,
): { from: string; smtp: Extract<DeliveryProviderConfig, { kind: 'smtp' }> } | null {
  if (!config.STAGING_LIVE_EMAIL || !config.STAGING_LIVE_SMTP_HOST) return null;
  return {
    from: config.STAGING_LIVE_MAIL_FROM!,
    smtp: {
      kind: 'smtp',
      host: config.STAGING_LIVE_SMTP_HOST,
      port: config.STAGING_LIVE_SMTP_PORT,
      secure: config.STAGING_LIVE_SMTP_SECURE,
      // Real addresses and sign-in links: never in plain text, except in tests.
      requireTLS: config.NODE_ENV === 'production' && !config.STAGING_LIVE_SMTP_SECURE,
      user: config.STAGING_LIVE_SMTP_USER,
      password: config.STAGING_LIVE_SMTP_PASSWORD,
      maxConnections: Math.min(config.DELIVERY_CONCURRENCY, 5),
    },
  };
}

export function deliveryProviderConfig(config: WorkerConfig): DeliveryProviderConfig {
  if (config.DELIVERY_PROVIDER === 'ses') {
    return {
      kind: 'ses',
      region: config.SES_REGION!,
      configurationSet: config.SES_CONFIGURATION_SET,
    };
  }
  return {
    kind: 'smtp',
    host: config.DELIVERY_SMTP_HOST ?? '127.0.0.1',
    port: config.DELIVERY_SMTP_PORT,
    secure: config.DELIVERY_SMTP_SECURE,
    // As for platform email: no silent fallback to plain text in production.
    requireTLS: config.NODE_ENV === 'production' && !config.DELIVERY_SMTP_SECURE,
    user: config.DELIVERY_SMTP_USER,
    password: config.DELIVERY_SMTP_PASSWORD,
    maxConnections: Math.min(config.DELIVERY_CONCURRENCY, 5),
  };
}
