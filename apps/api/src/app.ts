import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import type { CountryLookup } from './delivery/geoip.js';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import type pg from 'pg';
import { IMAGE_LIMITS, type ApiErrorBody } from '@mailora/shared';
import type { AppConfig } from './config.js';
import type { Database } from './db/client.js';
import type { JobSender } from './jobs/queue.js';
import { AppError } from './lib/errors.js';
import { registerOriginCheck } from './lib/csrf.js';
import { apiV1Routes } from './modules/api-v1/routes.js';
import { apiKeyRoutes } from './modules/integrations/keys.js';
import { webhookEndpointRoutes } from './modules/webhooks/routes.js';
import { LoginThrottle } from './lib/login-throttle.js';
import { recordPlatformError, recordingLog, errorCode } from './lib/platform-errors.js';
import { adminRoutes } from './modules/admin/routes.js';
import { platformRoutes, registerMaintenanceGate } from './modules/platform/routes.js';
import { SettingsCache } from './modules/platform/settings.js';
import { serializeError, serializeRequest } from './lib/log-serializers.js';
import { accountRoutes } from './modules/auth/account-routes.js';
import { mfaRoutes } from './modules/auth/mfa-routes.js';
import { settingsRoutes } from './modules/auth/settings-routes.js';
import { authRoutes } from './modules/auth/routes.js';
import { healthRoutes } from './modules/health/routes.js';
import { exportRoutes } from './modules/contacts/export-routes.js';
import { importRoutes } from './modules/imports/routes.js';
import { segmentRoutes } from './modules/segments/routes.js';
import { contactRoutes } from './modules/contacts/contact-routes.js';
import { taxonomyRoutes } from './modules/contacts/taxonomy-routes.js';
import { invitationRoutes } from './modules/invitations/routes.js';
import { organisationRoutes } from './modules/organisations/routes.js';
import { teamRoutes } from './modules/organisations/team-routes.js';
import { auditRoutes } from './modules/audit/routes.js';
import { dataExportRoutes } from './modules/exports/routes.js';
import { emailRoutes } from './modules/email/routes.js';
import { designRoutes } from './modules/designs/routes.js';
import { brandRoutes } from './modules/brand/routes.js';
import { campaignRoutes } from './modules/campaigns/routes.js';
import { sectionRoutes } from './modules/sections/routes.js';
import { templateRoutes } from './modules/templates/routes.js';
import { unsubscribeRoutes } from './modules/delivery/unsubscribe-routes.js';
import { formPublicRoutes } from './modules/forms/public-routes.js';
import { formRoutes } from './modules/forms/routes.js';
import { deliverabilityRoutes } from './modules/domains/deliverability-routes.js';
import { sendingDomainRoutes } from './modules/domains/routes.js';
import { trackingRoutes } from './modules/analytics/tracking-routes.js';
import { automationRoutes } from './modules/automations/routes.js';
import { analyticsRoutes } from './modules/analytics/routes.js';
import {
  confirmSnsSubscription,
  webhookRoutes,
  type WebhookDependencies,
} from './modules/delivery/webhook-routes.js';
import { createCertificateFetcher } from './delivery/sns.js';
import { createRenderPool, type RenderPool } from '@mailora/email';
import { createBillingDeps } from './modules/billing/deps.js';
import { billingRoutes, billingWebhookRoutes } from './modules/billing/routes.js';
import type { BillingDeps } from './modules/billing/service.js';
import { imageRoutes } from './modules/images/routes.js';
import type { Lookup } from './modules/automations/webhook.js';
import { createImageStore, type ImageStore } from './lib/storage/index.js';
import { createExportStore, type ExportStore } from './lib/storage/exports.js';

declare module 'fastify' {
  interface FastifyInstance {
    config: AppConfig;
    db: Database;
    pg: pg.Pool;
    loginThrottle: LoginThrottle;
    resetThrottle: { perRequester: LoginThrottle; perAccount: LoginThrottle };
    jobs: JobSender;
    /** Email rendering, off the event loop; started on first use. */
    renderer: RenderPool;
    /** Maintenance mode, announcement and sign-ups (ADR-0017), cached briefly. */
    platformSettings: SettingsCache;
    /** Every route as registered, for the generated API reference (slice 21c). */
    routeList: RegisteredRoute[];
    /** Where image files are stored (ADR-0022). */
    imageStore: ImageStore;
    /** Where background export files are kept, privately (ADR-0025). */
    exportStore: ExportStore;
    /** DNS for "Import from address" (replaced in tests). */
    imageLookup: Lookup | null;
    /** IP address to country, for opens and clicks (ADR-0033); null when not configured. */
    countryLookup: CountryLookup | null;
    /** Uploads and imports received or processed at once (IMAGE_LIMITS.concurrentPerProcess). */
    imageConcurrency: number;
  }
}

export interface RegisteredRoute {
  method: string;
  url: string;
}

export interface AppDependencies {
  config: AppConfig;
  db: Database;
  pool: pg.Pool;
  /** Enqueues background jobs (pg-boss in production and tests). */
  jobs: JobSender;
  /** Outbound calls the SES webhook makes (replaced in tests). */
  webhooks?: WebhookDependencies;
  /** Background export files (ADR-0025); built from the config when absent. */
  exportStore?: ExportStore;
  /** Billing provider and settings (ADR-0016); built from the config when absent. */
  billing?: BillingDeps;
  /** Image storage and import DNS (ADR-0022); built from the config when absent. */
  images?: { store?: ImageStore; lookup?: Lookup; concurrency?: number };
  /** Countries of opens and clicks (ADR-0033); none when absent. */
  countryLookup?: CountryLookup | null;
}

export async function buildApp({
  config,
  db,
  pool,
  jobs,
  webhooks,
  billing,
  images,
  exportStore,
  countryLookup,
}: AppDependencies): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: config.LOG_LEVEL,
      redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'],
      serializers: { err: serializeError, req: serializeRequest },
    },
    trustProxy: toTrustProxy(config.TRUST_PROXY),
    bodyLimit: 256 * 1024,
  });

  // Recorded before any plugin registers, so the list is complete.
  const routeList: RegisteredRoute[] = [];
  app.decorate('routeList', routeList);
  app.addHook('onRoute', (route) => {
    for (const method of [route.method].flat()) {
      if (method !== 'HEAD') routeList.push({ method, url: route.url });
    }
  });
  app.decorate('config', config);
  app.decorate('db', db);
  app.decorate('pg', pool);
  app.decorate('loginThrottle', new LoginThrottle(config.LOGIN_FAILURES_PER_ACCOUNT));
  // Password-reset emails. Per (email, IP): 3 an hour, so a third party cannot
  // use up the account owner's own quota. Per email: 10 an hour, so the form
  // cannot be used to flood an inbox from many addresses.
  app.decorate('resetThrottle', {
    perRequester: new LoginThrottle(3, 60 * 60 * 1000),
    perAccount: new LoginThrottle(10, 60 * 60 * 1000),
  });
  app.decorate('jobs', jobs);
  app.decorate('imageStore', images?.store ?? createImageStore(config, config.appOrigin));
  app.decorate('exportStore', exportStore ?? createExportStore(config));
  app.decorate('imageLookup', images?.lookup ?? null);
  app.decorate('countryLookup', countryLookup ?? null);
  app.decorate('imageConcurrency', images?.concurrency ?? IMAGE_LIMITS.concurrentPerProcess);
  app.decorate('platformSettings', new SettingsCache(db));
  app.decorate(
    'renderer',
    createRenderPool({
      timeoutMs: config.EMAIL_RENDER_TIMEOUT_MS,
      maxHeapMb: config.EMAIL_RENDER_MAX_HEAP_MB,
    }),
  );
  app.addHook('onClose', () => app.renderer.close());

  await app.register(helmet);
  await app.register(cookie);
  // In-memory store: correct for the single API process this deployment runs.
  // Move to a shared store before running more than one API instance (ADR-0001).
  await app.register(rateLimit, {
    global: false,
    errorResponseBuilder: (_request, context) =>
      new AppError(
        429,
        'RATE_LIMITED',
        `Too many attempts. Try again in ${Math.ceil(context.ttl / 1000)} seconds.`,
      ),
  });

  registerOriginCheck(app);
  registerMaintenanceGate(app);

  app.setErrorHandler((error: FastifyError | AppError, request, reply) => {
    if (error instanceof AppError) {
      const body: ApiErrorBody = {
        error: {
          code: error.code,
          message: error.message,
          fieldErrors: error.fieldErrors,
          ...(error.details ? { details: error.details } : {}),
        },
      };
      return reply.code(error.statusCode).send(body);
    }
    const status = error.statusCode ?? 500;
    if (status >= 400 && status < 500) {
      // Fastify's own client errors (bad JSON, wrong content type, body too
      // large) have safe messages; anything else gets a generic one.
      const isFastifyError = typeof error.code === 'string' && error.code.startsWith('FST_');
      return reply.code(status).send({
        error: isFastifyError
          ? { code: error.code, message: error.message }
          : { code: 'BAD_REQUEST', message: 'The request could not be processed.' },
      } satisfies ApiErrorBody);
    }
    request.log.error({ err: error }, 'unhandled error');
    // For the admin portal: the error's code and route only, never its message
    // (it may quote data) or the request.
    void recordPlatformError(db, {
      source: 'api',
      code: errorCode(error),
      route: `${request.method} ${request.routeOptions.url ?? 'unknown'}`,
    });
    return reply.code(500).send({
      error: { code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again.' },
    } satisfies ApiErrorBody);
  });

  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send({
      error: { code: 'NOT_FOUND', message: 'Not found.' },
    } satisfies ApiErrorBody),
  );

  await app.register(healthRoutes);
  await app.register(platformRoutes);
  await app.register(authRoutes);
  await app.register(accountRoutes);
  await app.register(settingsRoutes);
  await app.register(mfaRoutes);
  await app.register(organisationRoutes);
  await app.register(teamRoutes);
  await app.register(auditRoutes);
  await app.register(dataExportRoutes);
  await app.register(invitationRoutes);
  await app.register(taxonomyRoutes);
  await app.register(contactRoutes);
  await app.register(exportRoutes);
  await app.register(importRoutes);
  await app.register(segmentRoutes);
  await app.register(emailRoutes);
  await app.register(designRoutes);
  await app.register(templateRoutes);
  await app.register(sectionRoutes);
  await app.register(brandRoutes);
  await app.register(imageRoutes);
  await app.register(campaignRoutes);
  await app.register(sendingDomainRoutes);
  await app.register(deliverabilityRoutes);
  await app.register(analyticsRoutes);
  await app.register(unsubscribeRoutes);
  await app.register(trackingRoutes);
  await app.register(automationRoutes);
  await app.register(formRoutes);
  await app.register(formPublicRoutes);
  await app.register(apiV1Routes);
  await app.register(apiKeyRoutes);
  await app.register(webhookEndpointRoutes);
  const billingDeps =
    billing ?? createBillingDeps(config, { jobs, log: recordingLog(app.log, db, 'billing') });
  await app.register(billingRoutes(billingDeps));
  await app.register(billingWebhookRoutes(billingDeps));
  await app.register(adminRoutes(billingDeps));
  await app.register(
    webhookRoutes(
      webhooks ?? {
        certificates: createCertificateFetcher(),
        confirmSubscription: confirmSnsSubscription,
      },
    ),
  );

  return app;
}

/**
 * Fastify's types omit the numeric form; a hop count is equivalent to trusting
 * the `hops` nearest addresses (how proxy-addr compiles a number).
 */
function toTrustProxy(
  value: AppConfig['TRUST_PROXY'],
): boolean | string[] | ((address: string, hop: number) => boolean) {
  if (typeof value === 'number') return (_address, hop) => hop < value;
  return value;
}
