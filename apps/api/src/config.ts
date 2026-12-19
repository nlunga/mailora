import { z } from 'zod';
import { DEV_UNSUBSCRIBE_SECRET } from './delivery/unsubscribe-token.js';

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
  if (
    parsed.data.NODE_ENV === 'production' &&
    parsed.data.UNSUBSCRIBE_SECRET === DEV_UNSUBSCRIBE_SECRET
  ) {
    throw new Error('Invalid environment configuration:\n  UNSUBSCRIBE_SECRET must be set');
  }
  return { ...parsed.data, appOrigin: new URL(parsed.data.APP_ORIGIN).origin };
}
