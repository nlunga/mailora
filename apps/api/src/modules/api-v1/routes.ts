/**
 * API v1 (ADR-0015): one encapsulated plugin, so the key hooks apply to its
 * routes only.
 */
import type { FastifyInstance } from 'fastify';
import { apiV1CommerceRoutes } from './commerce.js';
import { apiV1ContactRoutes } from './contacts.js';
import { apiV1TransactionalRoutes } from './transactional.js';
import { openApiDocument } from './openapi.js';
import { registerApiV1Hooks, type ApiV1Options } from './plugin.js';

/** "METHOD /path" of every v1 route, for the OpenAPI completeness test. */
export const registeredV1Routes = new Set<string>();

export async function apiV1Routes(app: FastifyInstance, options: ApiV1Options = {}): Promise<void> {
  app.addHook('onRoute', (route) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    for (const m of methods) if (m !== 'HEAD') registeredV1Routes.add(`${m} ${route.url}`);
  });
  registerApiV1Hooks(app, options);
  const doc = JSON.stringify(openApiDocument(`${app.config.appOrigin}/api/v1`));
  app.get('/api/v1/openapi.json', async (_request, reply) =>
    reply
      .header('content-type', 'application/json; charset=utf-8')
      .header('cache-control', 'public, max-age=300')
      .send(doc),
  );
  await apiV1ContactRoutes(app);
  await apiV1CommerceRoutes(app);
  await apiV1TransactionalRoutes(app);
}
