import { z } from 'zod';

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
});

export type WorkerConfig = z.infer<typeof workerEnvSchema>;

export function loadWorkerConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const parsed = workerEnvSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid worker configuration:\n  ${problems.join('\n  ')}`);
  }
  return parsed.data;
}
