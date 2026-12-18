import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { RenderPoolError, type RenderResult } from '@mailora/email';
import {
  emailDocumentSchema,
  knownMergeTags,
  NO_CONTROL_CHARACTERS,
  type EmailPreview,
} from '@mailora/shared';
import { customFields } from '../../db/schema/index.js';
import { AppError } from '../../lib/errors.js';
import { requireAuth, userRateLimitKey } from '../../lib/http.js';
import { inActiveOrganisation } from '../../lib/organisation-scope.js';

/**
 * Rendering is CPU work in a single worker: keep it to a human pace. The
 * builder debounces previews, so 60 a minute per user is generous.
 */
const previewLimit = {
  config: { rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: userRateLimitKey } },
};

const previewBodySchema = z.object({
  document: emailDocumentSchema,
  subject: z
    .string()
    .max(200)
    .regex(NO_CONTROL_CHARACTERS, 'Use letters, numbers and punctuation only')
    .optional(),
});

/** Document problems keyed by their path (e.g. "document.rows.0.columns"), so the builder can point at them. */
export function documentError(error: z.ZodError): AppError {
  const fieldErrors: Record<string, string[]> = {};
  for (const issue of error.issues.slice(0, 50)) {
    const key = issue.path.join('.') || 'document';
    (fieldErrors[key] ??= []).push(issue.message);
  }
  return new AppError(400, 'VALIDATION_FAILED', 'The email design has problems.', fieldErrors);
}

function renderError(err: unknown, log: FastifyBaseLogger): never {
  if (err instanceof RenderPoolError) {
    if (err.code === 'RENDER_BUSY') {
      throw new AppError(503, 'RENDER_BUSY', 'Previews are busy right now. Try again in a moment.');
    }
    if (err.code === 'RENDER_TIMEOUT') {
      throw new AppError(
        503,
        'RENDER_TIMEOUT',
        'This email took too long to render. Try simplifying it.',
      );
    }
    if (err.code === 'RENDER_FAILED') {
      // A valid document should always render: this is a bug worth seeing.
      log.error({ err }, 'email render failed');
      throw new AppError(
        500,
        'RENDER_FAILED',
        'This email could not be rendered. Please try again.',
      );
    }
  }
  throw err;
}

export async function emailRoutes(app: FastifyInstance) {
  /**
   * Users with a render in progress. Rendering shares one worker across all
   * organisations, so each user gets one render at a time: a burst from one
   * account cannot fill the queue for everyone else.
   */
  const rendering = new Set<string>();

  /** Render an unsaved design to HTML and plain text, with design and compatibility issues. */
  app.post('/api/email/preview', previewLimit, async (request) => {
    const auth = await requireAuth(request);
    const parsed = previewBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) throw documentError(parsed.error);
    const { document, subject } = parsed.data;

    // Claim the slot before any await, so parallel requests cannot all pass the check.
    if (rendering.has(auth.user.id)) {
      throw new AppError(
        429,
        'RENDER_IN_PROGRESS',
        'A preview is already being made. Wait for it to finish.',
      );
    }
    rendering.add(auth.user.id);
    let result: RenderResult;
    try {
      const fieldKeys = await inActiveOrganisation(
        app.db,
        auth,
        'templates:read',
        async ({ tx, organisationId }) => {
          const fields = await tx
            .select({ key: customFields.key })
            .from(customFields)
            .where(eq(customFields.organisationId, organisationId));
          return fields.map((f) => f.key);
        },
      );
      // The database transaction is closed before the (slower) render.
      result = await app.renderer
        .render(document, {
          mergeTags: knownMergeTags(fieldKeys),
          title: subject,
          socialIconBaseUrl: app.config.EMAIL_SOCIAL_ICON_BASE_URL || undefined,
        })
        .catch((err: unknown) => renderError(err, request.log));
    } finally {
      rendering.delete(auth.user.id);
    }

    const response: EmailPreview = {
      html: result.html,
      text: result.text,
      issues: result.issues,
      sizeBytes: result.sizeBytes,
      merge: result.merge,
    };
    return response;
  });
}
