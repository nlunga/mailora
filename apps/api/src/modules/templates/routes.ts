import type { FastifyInstance } from 'fastify';
import { requireAuth } from '../../lib/http.js';
import { inActiveOrganisation } from '../../lib/organisation-scope.js';
import { LIBRARY } from './library.js';

/** The built-in template library: static, the same for every organisation. */
export async function templateRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/templates/library', async (request, reply) => {
    const auth = await requireAuth(request);
    await inActiveOrganisation(app.db, auth, 'templates:read', async () => undefined);
    reply.header('Cache-Control', 'private, max-age=3600');
    return { templates: LIBRARY };
  });
}
