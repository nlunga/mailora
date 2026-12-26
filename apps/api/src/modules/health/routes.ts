import type { FastifyInstance } from 'fastify';

export async function healthRoutes(app: FastifyInstance): Promise<void> {
  /** Liveness: the process is up and serving. Never touches dependencies. */
  app.get('/api/health', async () => ({ status: 'ok' }));

  /**
   * Workers: 200 while a worker has reported in the last two minutes, else
   * 503. For an external uptime monitor; not part of readiness, so the API
   * keeps serving while the worker restarts (ADR-0017).
   */
  // Polled by uptime monitors; limited so it cannot be used to load the database.
  app.get(
    '/api/health/worker',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (_request, reply) => {
      try {
        const { rows } = await app.pg.query<{ fresh: boolean }>(
          `select exists (select 1 from worker_heartbeats
                        where last_seen_at > now() - interval '2 minutes') as fresh`,
        );
        if (rows[0]?.fresh) return { status: 'ok' };
      } catch (err) {
        app.log.error({ err }, 'worker health check failed');
      }
      reply.code(503);
      return { status: 'unavailable' };
    },
  );

  /** Readiness: dependencies are reachable. Used by the proxy and deploy scripts. */
  app.get('/api/health/ready', async (_request, reply) => {
    const started = performance.now();
    try {
      await app.pg.query('select 1');
      return {
        status: 'ok',
        checks: { database: { status: 'ok', latencyMs: Math.round(performance.now() - started) } },
      };
    } catch (err) {
      app.log.error({ err }, 'readiness check failed');
      reply.code(503);
      return { status: 'unavailable', checks: { database: { status: 'error' } } };
    }
  });
}
