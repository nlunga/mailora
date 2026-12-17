import type { FastifyInstance } from 'fastify';

export async function healthRoutes(app: FastifyInstance): Promise<void> {
  /** Liveness: the process is up and serving. Never touches dependencies. */
  app.get('/api/health', async () => ({ status: 'ok' }));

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
