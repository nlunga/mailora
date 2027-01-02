import { z } from 'zod';
import { DEV_UNSUBSCRIBE_SECRET } from './delivery/unsubscribe-token.js';
import {
  DEV_DATA_ENCRYPTION_KEY,
  isDevEncryptionKey,
  parseEncryptionKey,
} from './lib/secret-box.js';

/**
 * Which proxies may set X-Forwarded-For. Never a blanket `true`: that trusts
 * every hop, letting clients forge their IP and dodge per-IP rate limits.
 * Accepts `false`, a hop count (e.g. `1` for one Nginx in front), or a
 * comma-separated list of proxy IPs/CIDRs.
 */
const trustProxySchema = z
  .string()
  .trim()
  .refine((v) => v !== 'true', {
    message: 'TRUST_PROXY=true trusts any client; use a hop count (e.g. 1) or proxy addresses',
  })
  .transform((v): false | number | string[] => {
    if (v === '' || v === 'false' || v === '0') return false;
    if (/^\d+$/.test(v)) return Number(v);
    return v
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
  });

/** Base URL for social icons in emails (shared with the worker's config). */
export const socialIconBaseUrlSchema = z
  .string()
  .trim()
  .default('')
  .refine((v) => v === '' || (/^https:\/\/[^\s"'<>]+\/$/.test(v) && URL.canParse(v)), {
    message: 'Use an https:// address ending in /',
  });

/** Mailora's own icons, in the web app's public files, unless another base is set (AUD-092). */
export const socialIconBaseUrl = (config: {
  APP_ORIGIN: string;
  EMAIL_SOCIAL_ICON_BASE_URL: string;
}): string =>
  config.EMAIL_SOCIAL_ICON_BASE_URL || `${new URL(config.APP_ORIGIN).origin}/email-icons/v1/`;

/** Comma-separated SNS topic ARNs. */
const topicArnList = z
  .string()
  .trim()
  .default('')
  .transform((v) =>
    v
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean),
  )
  .refine(
    (arns) =>
      arns.every((a) => /^arn:aws(-cn|-us-gov)?:sns:[a-z0-9-]+:\d{12}:[\w-]{1,256}$/.test(a)),
    {
      message: 'Use SNS topic ARNs separated by commas',
    },
  );

export const emptyAsUnset = (v: unknown) => (v === '' ? undefined : v);

/** Encrypts secrets at rest (DKIM private keys). API and worker must share it. */
export const dataEncryptionKeySchema = z.preprocess(
  emptyAsUnset,
  z
    .string()
    .refine((v) => parseEncryptionKey(v) !== null, {
      message: 'Use 32 random bytes, base64-encoded (openssl rand -base64 32)',
    })
    .default(DEV_DATA_ENCRYPTION_KEY),
);

/**
 * Retired data keys (ADR-0034), comma-separated: they only open values sealed
 * before a rotation, until the worker has sealed everything again.
 */
export const previousDataKeysSchema = z.preprocess(
  emptyAsUnset,
  z
    .string()
    .transform((v) =>
      v
        .split(',')
        .map((k) => k.trim())
        .filter((k) => k !== ''),
    )
    .refine((keys) => keys.length <= 3, { message: 'At most 3 previous keys' })
    .refine((keys) => keys.every((k) => parseEncryptionKey(k) !== null), {
      message: 'Each previous key must be 32 random bytes, base64-encoded',
    })
    .default([]),
);

/**
 * `require`: campaigns send only from a verified sending domain, signed with
 * its DKIM key. `warn`: unverified domains are a warning and mail goes
 * unsigned (local development and end-to-end tests only; refused in production).
 */
export const sendingDomainPolicySchema = z.enum(['require', 'warn']).default('require');

/** An SPF include the platform asks sending domains to publish (optional). */
export const spfIncludeSchema = z.preprocess(
  emptyAsUnset,
  z
    .string()
    .regex(
      /^(?=.{1,253}$)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/i,
      'Use a host name such as amazonses.com',
    )
    .transform((v) => v.toLowerCase())
    .optional(),
);

const optionalText = (max: number) =>
  z.preprocess((v) => (v === '' ? undefined : v), z.string().trim().max(max).optional());

/**
 * Image storage (ADR-0022); the API and the worker read the same variables.
 * `disk`: files under IMAGE_STORAGE_DIR, served at APP_ORIGIN/i/ (by Nginx in
 * production, by the API otherwise). `s3`: an S3-compatible bucket, served at
 * IMAGE_PUBLIC_BASE_URL (the bucket's public address or a CDN in front of it).
 */
export const imageStorageEnvShape = {
  IMAGE_STORAGE: z.enum(['disk', 's3']).default('disk'),
  IMAGE_STORAGE_DIR: z.string().trim().min(1).default('.data/images'),
  /** The public base address of stored images, without a trailing slash. */
  IMAGE_PUBLIC_BASE_URL: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z
      .string()
      .trim()
      .regex(/^https?:\/\/[^\s"'<>]+[^/]$/, 'Use an http(s):// address without a trailing slash')
      .optional(),
  ),
  IMAGE_S3_BUCKET: optionalText(255),
  IMAGE_S3_REGION: z.string().trim().min(1).default('us-east-1'),
  /** For S3-compatible services (MinIO, Backblaze B2, Cloudflare R2…); empty for AWS. */
  IMAGE_S3_ENDPOINT: z.preprocess((v) => (v === '' ? undefined : v), z.url().optional()),
  IMAGE_S3_FORCE_PATH_STYLE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  /** Empty: the default AWS credential chain (instance role, AWS_* variables). */
  IMAGE_S3_ACCESS_KEY_ID: optionalText(200),
  IMAGE_S3_SECRET_ACCESS_KEY: optionalText(200),
  /**
   * Background exports (ADR-0025): a private directory, or a private bucket
   * that shares the image settings' region, endpoint and credentials. Never
   * served directly: downloads go through the API.
   */
  EXPORT_STORAGE: z.enum(['disk', 's3']).default('disk'),
  EXPORT_STORAGE_DIR: z.string().trim().min(1).default('.data/exports'),
  EXPORT_S3_BUCKET: optionalText(255),
};

/** Image storage settings that cannot work. */
export function imageStorageProblems(config: {
  IMAGE_STORAGE: 'disk' | 's3';
  IMAGE_PUBLIC_BASE_URL?: string | undefined;
  IMAGE_S3_BUCKET?: string | undefined;
  IMAGE_S3_ACCESS_KEY_ID?: string | undefined;
  IMAGE_S3_SECRET_ACCESS_KEY?: string | undefined;
  EXPORT_STORAGE?: 'disk' | 's3';
  EXPORT_S3_BUCKET?: string | undefined;
}): string[] {
  const problems: string[] = [];
  if (config.EXPORT_STORAGE === 's3') {
    if (!config.EXPORT_S3_BUCKET) {
      problems.push('EXPORT_S3_BUCKET must be set for EXPORT_STORAGE=s3');
    } else if (config.EXPORT_S3_BUCKET === config.IMAGE_S3_BUCKET) {
      // The image bucket is publicly readable; exports hold contact data.
      problems.push('EXPORT_S3_BUCKET must be a private bucket, not IMAGE_S3_BUCKET');
    }
  }
  if (config.IMAGE_STORAGE === 's3') {
    if (!config.IMAGE_S3_BUCKET) problems.push('IMAGE_S3_BUCKET must be set for IMAGE_STORAGE=s3');
    if (!config.IMAGE_PUBLIC_BASE_URL) {
      problems.push('IMAGE_PUBLIC_BASE_URL must be set for IMAGE_STORAGE=s3');
    }
  }
  if (Boolean(config.IMAGE_S3_ACCESS_KEY_ID) !== Boolean(config.IMAGE_S3_SECRET_ACCESS_KEY)) {
    problems.push('Set both IMAGE_S3_ACCESS_KEY_ID and IMAGE_S3_SECRET_ACCESS_KEY, or neither');
  }
  return problems;
}

/** Billing (ADR-0016); the API and the worker read the same variables. */
export const billingEnvShape = {
  /** `paystack` charges cards; `fake` approves on a page in the app (refused in production). */
  BILLING_PROVIDER: z.enum(['paystack', 'fake']).default('fake'),
  /** Paystack secret key (sk_live_… or sk_test_…); also verifies webhook signatures. */
  PAYSTACK_SECRET_KEY: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z
      .string()
      .regex(
        /^sk_(live|test)_[A-Za-z0-9]{16,}$/,
        'Use a Paystack secret key (sk_live_… or sk_test_…)',
      )
      .optional(),
  ),
  /**
   * Allow an sk_test_ key in production, for a staging deployment that runs
   * with NODE_ENV=production. Never on the live site: test cards would buy plans.
   */
  PAYSTACK_ALLOW_TEST_KEY: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  /** VAT included in prices, e.g. 0.15; 0 when the seller is not VAT registered. */
  BILLING_VAT_RATE: z.coerce.number().min(0).max(0.5).default(0),
  /** Who issues invoices: shown on every invoice. */
  BILLING_SELLER_NAME: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.string().trim().min(1).max(200).default('Mailora'),
  ),
  BILLING_SELLER_ADDRESS: optionalText(500),
  BILLING_SELLER_VAT_NUMBER: optionalText(40),
  BILLING_SELLER_EMAIL: optionalText(254),
};

/** Billing settings refused in production. */
export function billingProblems(config: {
  BILLING_PROVIDER: 'paystack' | 'fake';
  PAYSTACK_SECRET_KEY?: string | undefined;
  PAYSTACK_ALLOW_TEST_KEY?: boolean;
}): string[] {
  const problems: string[] = [];
  if (config.BILLING_PROVIDER !== 'paystack') problems.push('BILLING_PROVIDER must be paystack');
  if (!config.PAYSTACK_SECRET_KEY) problems.push('PAYSTACK_SECRET_KEY must be set');
  else if (config.PAYSTACK_SECRET_KEY.startsWith('sk_test_') && !config.PAYSTACK_ALLOW_TEST_KEY) {
    problems.push(
      'PAYSTACK_SECRET_KEY must be a live key (sk_live_…), or set PAYSTACK_ALLOW_TEST_KEY=true for staging',
    );
  }
  return problems;
}

/**
 * Real copies of a staging server's email (ADR-0038); the API and the worker
 * read the same variables. Nothing is sent by these alone: an administrator
 * opens a limited period in the portal.
 */
export const liveEmailEnvShape = {
  /** Marks a staging server, whose usual SMTP server is a mail catcher. */
  STAGING_LIVE_EMAIL: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  STAGING_LIVE_SMTP_HOST: optionalText(253),
  STAGING_LIVE_SMTP_PORT: z.preprocess(
    emptyAsUnset,
    z.coerce.number().int().min(1).max(65535).default(587),
  ),
  /** true = implicit TLS (port 465); otherwise STARTTLS. */
  STAGING_LIVE_SMTP_SECURE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  STAGING_LIVE_SMTP_USER: optionalText(500),
  STAGING_LIVE_SMTP_PASSWORD: optionalText(2000),
  /** Sender of sign-up and password emails' real copies: an address the relay accepts. */
  STAGING_LIVE_MAIL_FROM: optionalText(320),
};

/** Mistakes in those settings, refused everywhere. */
export function liveEmailProblems(config: {
  STAGING_LIVE_EMAIL: boolean;
  STAGING_LIVE_SMTP_HOST?: string | undefined;
  STAGING_LIVE_MAIL_FROM?: string | undefined;
  PAYSTACK_SECRET_KEY?: string | undefined;
  DELIVERY_PROVIDER: 'smtp' | 'ses';
}): string[] {
  if (!config.STAGING_LIVE_EMAIL) return [];
  const problems: string[] = [];
  if (config.PAYSTACK_SECRET_KEY?.startsWith('sk_live_')) {
    problems.push('STAGING_LIVE_EMAIL is for staging: not with a live Paystack key');
  }
  if (config.DELIVERY_PROVIDER !== 'smtp') {
    problems.push('STAGING_LIVE_EMAIL needs DELIVERY_PROVIDER=smtp (the mail catcher)');
  }
  if (
    config.STAGING_LIVE_SMTP_HOST &&
    !/@[^@\s>]+\.[^@\s>]+>?$/.test(config.STAGING_LIVE_MAIL_FROM ?? '')
  ) {
    problems.push('STAGING_LIVE_MAIL_FROM must be an address at your own domain');
  }
  return problems;
}

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** Connection string for the least-privileged application role (subject to RLS). */
  DATABASE_URL: z.url(),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(100).default(15_000),
  /** Public origin of the web app, e.g. https://app.example.com. Used for CSRF origin checks. */
  APP_ORIGIN: z.url(),
  /** Idle timeout: a session unused for this long expires. */
  SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(14),
  /** Absolute lifetime: a session expires this long after sign-in, however active. */
  SESSION_ABSOLUTE_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  TRUST_PROXY: trustProxySchema.default(false),
  /**
   * DB-IP "IP to Country Lite" CSV (plain or .gz) for countries in reports
   * (ADR-0033). Unset: no countries. Read once at start-up.
   */
  GEOIP_COUNTRY_DB: z.string().trim().min(1).optional(),
  /** Per-IP limit on login and registration attempts. */
  AUTH_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(10),
  /** Failed logins allowed per account within 15 minutes before it is throttled. */
  LOGIN_FAILURES_PER_ACCOUNT: z.coerce.number().int().min(1).default(10),
  /** Largest CSV upload accepted, in bytes (the reverse proxy's body limit must allow it). */
  IMPORT_MAX_BYTES: z.coerce
    .number()
    .int()
    .min(1024)
    .max(200 * 1024 * 1024)
    .default(20 * 1024 * 1024),
  /** Most data rows one import may contain. */
  IMPORT_MAX_ROWS: z.coerce.number().int().min(1).max(1_000_000).default(100_000),
  /**
   * Where social icons in emails are served from (`<base><network>.png`).
   * Empty uses MJML's icons on Mailjet's CDN, a third party. Must end in /.
   */
  EMAIL_SOCIAL_ICON_BASE_URL: socialIconBaseUrlSchema,
  /** Longest an email may take to render (a fresh worker gets 15 s more to start). */
  EMAIL_RENDER_TIMEOUT_MS: z.coerce.number().int().min(3000).max(60_000).default(10_000),
  /**
   * Heap ceiling of the email render thread, in MB. Its own cap, on top of the
   * process's heap: both must fit inside a container's memory limit (ADR-0018).
   */
  EMAIL_RENDER_MAX_HEAP_MB: z.coerce.number().int().min(64).max(2048).default(256),
  /** Verifies unsubscribe links; the worker must sign with the same value (ADR-0010). */
  UNSUBSCRIBE_SECRET: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.string().min(32).default(DEV_UNSUBSCRIBE_SECRET),
  ),
  /**
   * SNS topics allowed to post Amazon SES events to /api/webhooks/ses. Empty
   * turns the endpoint off (404).
   */
  SES_SNS_TOPIC_ARNS: topicArnList,
  DATA_ENCRYPTION_KEY: dataEncryptionKeySchema,
  DATA_ENCRYPTION_KEY_PREVIOUS: previousDataKeysSchema,
  SENDING_DOMAIN_POLICY: sendingDomainPolicySchema,
  SENDING_SPF_INCLUDE: spfIncludeSchema,
  /** The worker's sending rate (same variable), shown on the deliverability page. */
  DELIVERY_RATE_PER_SECOND: z.coerce.number().min(0.1).max(500).default(10),
  /** Read by reports: only SES reports deliveries (ADR-0012). */
  DELIVERY_PROVIDER: z.enum(['smtp', 'ses']).default('smtp'),
  /** The file system the resource monitor reports on (ADR-0017). */
  MONITOR_DISK_PATH: z.string().min(1).default('/'),
  ...billingEnvShape,
  ...liveEmailEnvShape,
  ...imageStorageEnvShape,
});

export type AppConfig = z.infer<typeof envSchema> & { appOrigin: string };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    // Report variable names only; never echo values, which may be secrets.
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid environment configuration:\n  ${problems.join('\n  ')}`);
  }
  if (parsed.data.SESSION_ABSOLUTE_TTL_DAYS < parsed.data.SESSION_TTL_DAYS) {
    throw new Error(
      'Invalid environment configuration:\n  SESSION_ABSOLUTE_TTL_DAYS must be >= SESSION_TTL_DAYS',
    );
  }
  const storageProblems = [...imageStorageProblems(parsed.data), ...liveEmailProblems(parsed.data)];
  if (storageProblems.length > 0) {
    throw new Error(`Invalid environment configuration:\n  ${storageProblems.join('\n  ')}`);
  }
  if (parsed.data.NODE_ENV === 'production') {
    const problems = [...productionSecretProblems(parsed.data), ...billingProblems(parsed.data)];
    if (problems.length > 0) {
      throw new Error(`Invalid environment configuration:\n  ${problems.join('\n  ')}`);
    }
  }
  return { ...parsed.data, appOrigin: new URL(parsed.data.APP_ORIGIN).origin };
}

/** Settings both processes refuse in production. */
export function productionSecretProblems(config: {
  UNSUBSCRIBE_SECRET: string;
  DATA_ENCRYPTION_KEY: string;
  DATA_ENCRYPTION_KEY_PREVIOUS?: readonly string[];
  SENDING_DOMAIN_POLICY: 'require' | 'warn';
}): string[] {
  const problems: string[] = [];
  if (config.UNSUBSCRIBE_SECRET === DEV_UNSUBSCRIBE_SECRET) {
    problems.push('UNSUBSCRIBE_SECRET must be set');
  }
  if (isDevEncryptionKey(config.DATA_ENCRYPTION_KEY)) {
    problems.push('DATA_ENCRYPTION_KEY must be set');
  }
  const current = parseEncryptionKey(config.DATA_ENCRYPTION_KEY);
  for (const previous of config.DATA_ENCRYPTION_KEY_PREVIOUS ?? []) {
    const key = parseEncryptionKey(previous);
    // A rotation that kept the same key, or the development key, is a mistake.
    if (key && current && key.equals(current)) {
      problems.push('DATA_ENCRYPTION_KEY_PREVIOUS must not repeat DATA_ENCRYPTION_KEY');
    } else if (isDevEncryptionKey(previous)) {
      problems.push('DATA_ENCRYPTION_KEY_PREVIOUS must not hold the development key');
    }
  }
  if (config.SENDING_DOMAIN_POLICY !== 'require') {
    problems.push('SENDING_DOMAIN_POLICY=warn is not allowed');
  }
  return problems;
}
