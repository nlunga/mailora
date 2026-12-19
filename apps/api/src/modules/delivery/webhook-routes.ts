/**
 * Amazon SES events through SNS (ADR-0010): POST /api/webhooks/ses.
 *
 * Off (404) unless SES_SNS_TOPIC_ARNS lists the topics to accept. Every
 * message must pass SNS signature verification before anything is done with
 * it. Subscription confirmations are confirmed by visiting the (verified,
 * SNS-hosted) SubscribeURL. Responses: 200 once handled (including events
 * that match no campaign), 403 for anything unverified, 400 for malformed
 * bodies; a 5xx makes SNS retry, which is safe (events apply once).
 */
import type { FastifyInstance } from 'fastify';
import { applyProviderEvent } from '../../delivery/events.js';
import {
  isSnsUrl,
  parseSesEvent,
  snsMessageSchema,
  verifySnsMessage,
  type CertificateFetcher,
} from '../../delivery/sns.js';
import { AppError } from '../../lib/errors.js';

export interface WebhookDependencies {
  /** Fetches SNS signing certificates (cached). */
  certificates: CertificateFetcher;
  /** Visits a verified SubscribeURL. */
  confirmSubscription: (url: string) => Promise<void>;
}

export function webhookRoutes(deps: WebhookDependencies) {
  return async (app: FastifyInstance): Promise<void> => {
    // SNS posts JSON with `Content-Type: text/plain`.
    app.removeAllContentTypeParsers();
    app.addContentTypeParser(
      ['text/plain', 'application/json'],
      { parseAs: 'string', bodyLimit: 256 * 1024 },
      (_request, body, done) => {
        try {
          done(null, JSON.parse(body as string));
        } catch {
          done(new AppError(400, 'BAD_REQUEST', 'The request body is not valid JSON.'), undefined);
        }
      },
    );

    app.post(
      '/api/webhooks/ses',
      { config: { rateLimit: { max: 1200, timeWindow: '1 minute' } } },
      async (request, reply) => {
        const topics = app.config.SES_SNS_TOPIC_ARNS;
        if (topics.length === 0) throw new AppError(404, 'NOT_FOUND', 'Not found.');
        const parsed = snsMessageSchema.safeParse(request.body);
        if (!parsed.success) {
          throw new AppError(400, 'BAD_REQUEST', 'This is not an SNS message.');
        }
        const message = parsed.data;
        const verdict = await verifySnsMessage(message, topics, deps.certificates);
        if (!verdict.ok) {
          request.log.warn({ reason: verdict.reason, type: message.Type }, 'SNS message refused');
          throw new AppError(403, 'SIGNATURE_INVALID', 'The message could not be verified.');
        }

        if (message.Type === 'SubscriptionConfirmation') {
          if (!message.SubscribeURL || !isSnsUrl(message.SubscribeURL, 'subscribe')) {
            throw new AppError(400, 'BAD_REQUEST', 'The subscription URL is not an SNS address.');
          }
          await deps.confirmSubscription(message.SubscribeURL);
          request.log.info({ topic: message.TopicArn }, 'SNS subscription confirmed');
          return reply.code(200).send({ ok: true });
        }
        if (message.Type === 'UnsubscribeConfirmation') {
          request.log.warn({ topic: message.TopicArn }, 'SNS subscription removed');
          return reply.code(200).send({ ok: true });
        }

        const event = parseSesEvent(message.Message);
        const outcome = event ? await applyProviderEvent(app.db, event) : 'ignored';
        // Event type and outcome only: never addresses.
        request.log.info({ type: event?.type ?? 'unknown', outcome }, 'SES event');
        if (outcome === 'retry') {
          // Not recorded yet (see RECENT_EVENT_MS): SNS sends it again.
          return reply.code(503).send({ ok: false });
        }
        return reply.code(200).send({ ok: true });
      },
    );
  };
}

/** Confirm an SNS subscription: a GET to its (already verified) URL. */
export async function confirmSnsSubscription(url: string): Promise<void> {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`Subscription confirmation failed: ${response.status}`);
}
