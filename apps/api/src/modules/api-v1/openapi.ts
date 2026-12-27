/**
 * The OpenAPI 3.1 description of API v1 (ADR-0015), served at
 * GET /api/v1/openapi.json and shown in the app's API reference.
 * Keep it in step with the routes: test/api-v1.test.ts checks that every
 * v1 route is described and every described path exists.
 */
import {
  API_KEY_SCOPES,
  API_KEY_SCOPE_LABELS,
  COMMERCE_EVENT_TYPES,
  INTEGRATION_LIMITS,
  RECIPIENT_STATUSES,
  TRANSACTIONAL_LIMITS,
  WEBHOOK_EVENTS,
} from '@mailora/shared';

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: unknown) => ({ 'application/json': { schema } });
const errors = {
  '400': { description: 'Invalid input', content: json(ref('Error')) },
  '401': { description: 'Missing, wrong, expired or revoked key', content: json(ref('Error')) },
  '403': { description: 'The key lacks the scope', content: json(ref('Error')) },
  '429': {
    description:
      'RATE_LIMITED (per minute), or PLAN_LIMIT when the plan’s monthly API requests are used up (until the next month); see Retry-After',
    content: json(ref('Error')),
  },
};
const page = (item: string) => ({
  type: 'object',
  required: ['items', 'nextCursor'],
  properties: {
    items: { type: 'array', items: ref(item) },
    nextCursor: { type: ['string', 'null'], description: 'Pass as `cursor` for the next page.' },
  },
});
const listParams = [
  {
    name: 'limit',
    in: 'query',
    schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
  },
  { name: 'cursor', in: 'query', schema: { type: 'string' } },
];
const idParam = (name = 'id') => ({
  name,
  in: 'path',
  required: true,
  schema: { type: 'string', format: 'uuid' },
});
const scoped = (scope: string, op: Record<string, unknown>) => ({
  ...op,
  security: [{ apiKey: [] }],
  'x-mailora-scope': scope,
  description: `${(op.description as string | undefined) ?? ''}\n\nScope: \`${scope}\`.`.trim(),
});

export function openApiDocument(serverUrl: string) {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Mailora API',
      version: '1',
      description: [
        'Authenticate with `Authorization: Bearer <API key>`. Create keys under Integrations.',
        `Each key may make ${INTEGRATION_LIMITS.requestsPerMinute} requests a minute (headers \`RateLimit-Limit\`, \`RateLimit-Remaining\`, \`RateLimit-Reset\`).`,
        'Errors have the shape `{ "error": { "code", "message", "fieldErrors"? } }`.',
        'Webhooks are signed: `Mailora-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">` with the endpoint secret. Compare in constant time and refuse timestamps older than 5 minutes. `Mailora-Webhook-Id` repeats on retries: use it to ignore duplicates.',
        `Webhook events: ${WEBHOOK_EVENTS.map((e) => `\`${e}\``).join(', ')}.`,
      ].join('\n\n'),
    },
    servers: [{ url: serverUrl }],
    components: {
      securitySchemes: {
        apiKey: {
          type: 'http',
          scheme: 'bearer',
          description: `Scopes: ${API_KEY_SCOPES.map((s) => `\`${s}\` (${API_KEY_SCOPE_LABELS[s]})`).join('; ')}.`,
        },
      },
      schemas: {
        Error: {
          type: 'object',
          properties: {
            error: {
              type: 'object',
              required: ['code', 'message'],
              properties: {
                code: { type: 'string' },
                message: { type: 'string' },
                fieldErrors: {
                  type: 'object',
                  additionalProperties: { type: 'array', items: { type: 'string' } },
                },
                details: {
                  type: 'object',
                  description:
                    'With PLAN_LIMIT: `limit` (which limit), `allowed` (the plan’s number) and `planKey`.',
                },
              },
            },
          },
        },
        Contact: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            email: { type: 'string', format: 'email' },
            firstName: { type: ['string', 'null'] },
            lastName: { type: ['string', 'null'] },
            emailStatus: { type: 'string', enum: ['active', 'bounced', 'suppressed'] },
            fields: { type: 'object', description: 'Custom field values by key.' },
            tags: { type: 'array', items: { type: 'string' } },
            subscriptions: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  audienceId: { type: 'string', format: 'uuid' },
                  audienceName: { type: 'string' },
                  status: { type: 'string', enum: ['subscribed', 'pending', 'unsubscribed'] },
                },
              },
            },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
          },
        },
        ContactCreate: {
          type: 'object',
          required: ['email'],
          properties: {
            email: { type: 'string', format: 'email' },
            firstName: { type: ['string', 'null'], maxLength: 100 },
            lastName: { type: ['string', 'null'], maxLength: 100 },
            fields: { type: 'object', description: 'Custom field values by key.' },
            tagIds: { type: 'array', items: { type: 'string', format: 'uuid' }, maxItems: 50 },
            subscriptions: {
              type: 'array',
              maxItems: 20,
              items: {
                type: 'object',
                required: ['audienceId', 'status'],
                properties: {
                  audienceId: { type: 'string', format: 'uuid' },
                  status: { type: 'string', enum: ['subscribed', 'pending'] },
                },
              },
            },
            consentAttested: {
              type: 'boolean',
              description:
                'Required (true) to subscribe: you confirm you have this person’s permission to email them.',
            },
            upsert: {
              type: 'boolean',
              description:
                'Update the contact with this email instead of answering 409. Tags are added; existing subscriptions are kept.',
            },
          },
        },
        ContactUpdate: {
          type: 'object',
          properties: {
            email: { type: 'string', format: 'email' },
            firstName: { type: ['string', 'null'] },
            lastName: { type: ['string', 'null'] },
            fields: { type: 'object' },
          },
        },
        Campaign: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            name: { type: 'string' },
            status: { type: 'string' },
            subject: { type: 'string' },
            scheduledAt: { type: ['string', 'null'], format: 'date-time' },
            startedAt: { type: ['string', 'null'], format: 'date-time' },
            completedAt: { type: ['string', 'null'], format: 'date-time' },
            createdAt: { type: 'string', format: 'date-time' },
            totals: {
              type: 'object',
              description:
                'Opens and clicks count people only. Revenue is in minor units per currency.',
            },
          },
        },
        CommerceEvent: {
          type: 'object',
          required: ['type', 'email', 'externalId', 'currency', 'total'],
          properties: {
            type: { type: 'string', enum: [...COMMERCE_EVENT_TYPES] },
            email: { type: 'string', format: 'email' },
            externalId: {
              type: 'string',
              maxLength: 100,
              description: 'Your id for the order or cart. Repeats are recognised.',
            },
            occurredAt: { type: 'string', format: 'date-time' },
            currency: { type: 'string', pattern: '^[A-Za-z]{3}$' },
            total: { type: 'integer', minimum: 0, description: 'In minor units (cents).' },
            items: {
              type: 'array',
              maxItems: INTEGRATION_LIMITS.commerceItems,
              items: {
                type: 'object',
                required: ['name', 'quantity', 'unitPrice'],
                properties: {
                  name: { type: 'string' },
                  sku: { type: ['string', 'null'] },
                  quantity: { type: 'integer', minimum: 1 },
                  unitPrice: { type: 'integer', minimum: 0 },
                },
              },
            },
            url: {
              type: ['string', 'null'],
              format: 'uri',
              description: 'https:// link to the cart.',
            },
          },
        },
        TransactionalSend: {
          type: 'object',
          required: ['to'],
          additionalProperties: false,
          properties: {
            to: { type: 'string', format: 'email' },
            firstName: {
              type: 'string',
              maxLength: 100,
              description: 'Used only when the address is not a contact yet.',
            },
            lastName: { type: 'string', maxLength: 100 },
            data: {
              type: 'object',
              maxProperties: TRANSACTIONAL_LIMITS.dataFields,
              description:
                "Values for the email's data fields, shown where it uses `{{data.<key>}}`. Keys must be data fields of the email.",
              additionalProperties: {
                type: ['string', 'number', 'boolean', 'null'],
                maxLength: TRANSACTIONAL_LIMITS.value,
              },
            },
            idempotencyKey: {
              type: 'string',
              maxLength: TRANSACTIONAL_LIMITS.idempotencyKey,
              pattern: '^[A-Za-z0-9_.:-]+$',
              description:
                'A request with a key already used returns the first message, and sends nothing.',
            },
          },
        },
        TransactionalMessage: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            status: { type: 'string', enum: [...RECIPIENT_STATUSES] },
            failure: { type: ['string', 'null'] },
            duplicate: { type: 'boolean' },
            createdAt: { type: 'string', format: 'date-time' },
            sentAt: { type: ['string', 'null'], format: 'date-time' },
            deliveredAt: { type: ['string', 'null'], format: 'date-time' },
            bouncedAt: { type: ['string', 'null'], format: 'date-time' },
            complainedAt: { type: ['string', 'null'], format: 'date-time' },
            openedAt: { type: ['string', 'null'], format: 'date-time' },
            clickedAt: { type: ['string', 'null'], format: 'date-time' },
          },
        },
        CommerceEventResult: {
          type: 'object',
          properties: {
            matched: {
              type: 'boolean',
              description: 'False when no contact has this email: nothing is stored.',
            },
            id: { type: 'string', format: 'uuid' },
            duplicate: { type: 'boolean' },
            attributedCampaignId: {
              type: ['string', 'null'],
              format: 'uuid',
              description:
                'The campaign the person last clicked within 5 days before the order. Only for keys that also have contacts:read.',
            },
            startsAutomations: {
              type: 'boolean',
              description:
                'Only events from the last 24 hours start automations; older ones (a history import) count for revenue only.',
            },
          },
        },
        NamedList: page('Named'),
        Named: {
          type: 'object',
          properties: { id: { type: 'string' }, name: { type: 'string' } },
        },
      },
    },
    paths: {
      '/contacts': {
        get: scoped('contacts:read', {
          summary: 'List contacts',
          description:
            'Newest first. With `updatedSince`, contacts changed since then (details, subscriptions or tags), oldest change first (for syncing). Start each sync a few minutes before the last one ended, to cover changes still being saved.',
          parameters: [
            ...listParams,
            { name: 'email', in: 'query', schema: { type: 'string', format: 'email' } },
            { name: 'updatedSince', in: 'query', schema: { type: 'string', format: 'date-time' } },
          ],
          responses: {
            '200': { description: 'A page', content: json(page('Contact')) },
            ...errors,
          },
        }),
        post: scoped('contacts:write', {
          summary: 'Create (or upsert) a contact',
          description:
            'Someone who unsubscribed is never subscribed again through the API. An address that was suppressed stays suppressed.',
          requestBody: { required: true, content: json(ref('ContactCreate')) },
          responses: {
            '201': { description: 'Created', content: json(ref('Contact')) },
            '200': { description: 'Updated (upsert)', content: json(ref('Contact')) },
            '409': {
              description: 'CONTACT_EXISTS or RESUBSCRIBE_REFUSED',
              content: json(ref('Error')),
            },
            '402': {
              description: 'PLAN_LIMIT: the plan’s contact limit is reached',
              content: json(ref('Error')),
            },
            ...errors,
          },
        }),
      },
      '/contacts/{id}': {
        parameters: [idParam()],
        get: scoped('contacts:read', {
          summary: 'Get a contact',
          responses: {
            '200': { description: 'The contact', content: json(ref('Contact')) },
            ...errors,
          },
        }),
        patch: scoped('contacts:write', {
          summary: 'Change a contact',
          requestBody: { required: true, content: json(ref('ContactUpdate')) },
          responses: {
            '200': { description: 'The contact', content: json(ref('Contact')) },
            ...errors,
          },
        }),
        delete: scoped('contacts:write', {
          summary: 'Delete a contact',
          description:
            'An unsubscribe or suppression is kept as a hashed entry, so the address is not emailed again if re-added.',
          responses: { '204': { description: 'Deleted' }, ...errors },
        }),
      },
      '/contacts/{id}/subscriptions/{audienceId}': {
        parameters: [idParam(), idParam('audienceId')],
        put: scoped('contacts:write', {
          summary: 'Set a subscription',
          requestBody: {
            required: true,
            content: json({
              type: 'object',
              required: ['status'],
              properties: {
                status: { type: 'string', enum: ['subscribed', 'pending', 'unsubscribed'] },
                consentAttested: { type: 'boolean' },
              },
            }),
          },
          responses: {
            '200': { description: 'The contact', content: json(ref('Contact')) },
            ...errors,
          },
        }),
        delete: scoped('contacts:write', {
          summary: 'Remove from an audience',
          description: 'Refused for someone who unsubscribed: that record is kept.',
          responses: { '204': { description: 'Removed' }, ...errors },
        }),
      },
      '/contacts/{id}/tags': {
        parameters: [idParam()],
        post: scoped('contacts:write', {
          summary: 'Add or remove tags',
          requestBody: {
            required: true,
            content: json({
              type: 'object',
              properties: {
                add: { type: 'array', items: { type: 'string', format: 'uuid' } },
                remove: { type: 'array', items: { type: 'string', format: 'uuid' } },
              },
            }),
          },
          responses: {
            '200': { description: 'The contact', content: json(ref('Contact')) },
            ...errors,
          },
        }),
      },
      '/audiences': {
        get: scoped('contacts:read', {
          summary: 'List audiences',
          responses: {
            '200': { description: 'All audiences', content: json(ref('NamedList')) },
            ...errors,
          },
        }),
      },
      '/tags': {
        get: scoped('contacts:read', {
          summary: 'List tags',
          responses: {
            '200': { description: 'All tags', content: json(ref('NamedList')) },
            ...errors,
          },
        }),
      },
      '/custom-fields': {
        get: scoped('contacts:read', {
          summary: 'List custom fields',
          responses: { '200': { description: 'Keys, labels and types' }, ...errors },
        }),
      },
      '/campaigns': {
        get: scoped('campaigns:read', {
          summary: 'List campaigns',
          parameters: listParams,
          responses: {
            '200': { description: 'A page', content: json(page('Campaign')) },
            ...errors,
          },
        }),
      },
      '/campaigns/{id}': {
        parameters: [idParam()],
        get: scoped('campaigns:read', {
          summary: 'Get a campaign with its totals',
          responses: {
            '200': { description: 'The campaign', content: json(ref('Campaign')) },
            ...errors,
          },
        }),
      },
      '/events': {
        post: scoped('events:write', {
          summary: 'Send an order or abandoned cart',
          description: `Stored only for known contacts. Orders are attributed to the campaign a person clicked within ${INTEGRATION_LIMITS.attributionDays} days before. Starts "places an order" or "abandons a cart" automations.`,
          requestBody: { required: true, content: json(ref('CommerceEvent')) },
          responses: {
            '201': { description: 'Stored', content: json(ref('CommerceEventResult')) },
            '200': {
              description: 'Not matched, or a repeat',
              content: json(ref('CommerceEventResult')),
            },
            ...errors,
          },
        }),
      },
      '/transactional/{id}/send': {
        post: scoped('transactional:send', {
          summary: 'Send a transactional email to one address',
          description:
            'The email must be started in Mailora. The address becomes a contact if it is not one; bounced, complained and suppressed addresses are skipped. Counts towards the monthly emails. A paused email keeps the message until it is resumed.',
          parameters: [idParam()],
          requestBody: { required: true, content: json(ref('TransactionalSend')) },
          responses: {
            '202': {
              description: 'Accepted for sending',
              content: json(ref('TransactionalMessage')),
            },
            '200': {
              description: 'A repeat of an earlier idempotency key: the first message',
              content: json(ref('TransactionalMessage')),
            },
            ...errors,
          },
        }),
      },
      '/transactional/messages/{messageId}': {
        get: scoped('transactional:send', {
          summary: 'Get a transactional message',
          parameters: [
            {
              name: 'messageId',
              in: 'path',
              required: true,
              schema: { type: 'string', pattern: '^[1-9][0-9]{0,17}$' },
            },
          ],
          responses: {
            '200': { description: 'The message', content: json(ref('TransactionalMessage')) },
            ...errors,
          },
        }),
      },
    },
  };
}
