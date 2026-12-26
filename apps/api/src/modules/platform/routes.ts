import type { FastifyInstance } from 'fastify';
import { AppError } from '../../lib/errors.js';
import { isCookielessPath, requestPath } from '../../lib/csrf.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Writes that continue during maintenance: administrators (who turn it off),
 * signing in and out, and what arrives from outside (provider webhooks,
 * unsubscribes, public forms), which would otherwise be lost.
 */
function allowedInMaintenance(path: string): boolean {
  return (
    path.startsWith('/api/admin/') ||
    path === '/api/auth/login' ||
    path === '/api/auth/logout' ||
    isCookielessPath(path)
  );
}

export async function platformRoutes(app: FastifyInstance): Promise<void> {
  /** Public: what the web app shows above every page (ADR-0017). */
  app.get('/api/platform/status', async (_request, reply) => {
    const settings = await app.platformSettings.get();
    reply.header('cache-control', 'no-store');
    return {
      maintenance: settings.maintenance,
      announcement: settings.announcement.message ? settings.announcement : null,
      signupsEnabled: settings.signups.enabled,
    };
  });
}

/**
 * Maintenance mode: reading continues, customer changes wait. A 503 with
 * Retry-After tells API clients to come back; the web app shows the message.
 */
export function registerMaintenanceGate(app: FastifyInstance): void {
  app.addHook('onRequest', async (request, reply) => {
    if (SAFE_METHODS.has(request.method)) return;
    const path = requestPath(request.url);
    if (!path.startsWith('/api/') || allowedInMaintenance(path)) return;
    const { maintenance } = await app.platformSettings.get();
    if (!maintenance.enabled) return;
    reply.header('retry-after', '300');
    throw new AppError(
      503,
      'MAINTENANCE',
      maintenance.message ||
        'Mailora is undergoing maintenance. Changes are paused for a few minutes.',
    );
  });
}
