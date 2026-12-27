/**
 * The webhook outbox (ADR-0015): events become one delivery row per active
 * endpoint that wants them, written in the caller's transaction, so a change
 * that rolls back sends nothing and a committed one is never lost. The worker
 * delivers them (jobs/webhooks.ts).
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { ConsentSource, ContactEventKind, WebhookEventType } from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import { loadApiContacts } from '../contacts/public-shape.js';

/** Authenticated data for sealing an endpoint's secret: a copied ciphertext opens nowhere else. */
export const WEBHOOK_ENDPOINT_CONTEXT = (organisationId: string, id: string) =>
  `webhook-endpoint:${organisationId}:${id}`;

export interface WebhookEventInput {
  type: WebhookEventType;
  data: Record<string, unknown>;
}

export interface WebhookPayload {
  id: string;
  type: WebhookEventType;
  createdAt: string;
  organisationId: string;
  data: Record<string, unknown>;
}

type Endpoint = {
  id: string;
  events: string[];
};

async function activeEndpoints(tx: Transaction, organisationId: string): Promise<Endpoint[]> {
  return (
    await tx.execute<Endpoint>(sql`
      select id, events from webhook_endpoints
      where organisation_id = ${organisationId} and status = 'active'`)
  ).rows;
}

/** Whether any active endpoint wants one of these event types (a cheap first check). */
export async function wantsAny(
  tx: Transaction,
  organisationId: string,
  types: readonly WebhookEventType[],
): Promise<Endpoint[] | null> {
  const endpoints = await activeEndpoints(tx, organisationId);
  return endpoints.some((e) => types.some((t) => e.events.includes(t))) ? endpoints : null;
}

export function webhookPayload(
  organisationId: string,
  event: WebhookEventInput,
  now = new Date(),
): WebhookPayload {
  return {
    id: randomUUID(),
    type: event.type,
    createdAt: now.toISOString(),
    organisationId,
    data: event.data,
  };
}

/** Queue deliveries for these events to every active endpoint subscribed to them. */
export async function emitWebhookEvents(
  tx: Transaction,
  organisationId: string,
  events: readonly WebhookEventInput[],
  endpoints?: Endpoint[],
): Promise<number> {
  if (events.length === 0) return 0;
  const targets = endpoints ?? (await activeEndpoints(tx, organisationId));
  if (targets.length === 0) return 0;
  const rows: Array<{ endpointId: string; payload: WebhookPayload; contactId: string | null }> = [];
  for (const event of events) {
    const wanting = targets.filter((e) => e.events.includes(event.type));
    if (wanting.length === 0) continue;
    const payload = webhookPayload(organisationId, event);
    const contactId = payloadContactId(event.data);
    for (const e of wanting) rows.push({ endpointId: e.id, payload, contactId });
  }
  if (rows.length === 0) return 0;
  await tx.execute(sql`
    insert into webhook_deliveries
      (organisation_id, endpoint_id, event_id, event_type, payload, contact_id)
    select ${organisationId}, r.endpoint_id, r.event_id, r.event_type, r.payload, r.contact_id
    from jsonb_to_recordset(${JSON.stringify(
      rows.map((r) => ({
        endpoint_id: r.endpointId,
        event_id: r.payload.id,
        event_type: r.payload.type,
        payload: r.payload,
        contact_id: r.contactId,
      })),
    )}::jsonb) as r(endpoint_id uuid, event_id uuid, event_type text, payload jsonb, contact_id uuid)`);
  return rows.length;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The contact a payload describes (`data.contact.id`), if any. */
function payloadContactId(data: Record<string, unknown>): string | null {
  const contact = data.contact;
  if (!contact || typeof contact !== 'object') return null;
  const id = (contact as Record<string, unknown>).id;
  return typeof id === 'string' && UUID.test(id) ? id : null;
}

/**
 * Deleting contacts erases what earlier webhook deliveries hold about them
 * (AUD-234): `data.contact` keeps only the id and `data.erased` is set; the
 * event's other details (an order's items, the form) stay. This applies
 * whether a delivery was sent or is still waiting (it then goes out erased,
 * unless the worker is already sending it). The
 * `contact.deleted` event keeps the address until it is delivered or given
 * up on (a database trigger erases it then), so the receiver can act on it.
 */
export async function eraseContactWebhookData(
  tx: Transaction,
  organisationId: string,
  contactIds: readonly string[],
): Promise<number> {
  if (contactIds.length === 0) return 0;
  const result = await tx.execute(sql`
    update webhook_deliveries d
    set payload = app_erased_webhook_payload(d.payload, d.contact_id)
    where d.id in (
      -- Locked in id order, like the worker's own updates, so the two never deadlock.
      select id from webhook_deliveries
      where organisation_id = ${organisationId}
        and contact_id = any(${`{${contactIds.join(',')}}`}::uuid[])
        and event_type <> 'contact.deleted'
        and not coalesce((payload->'data'->>'erased')::boolean, false)
      order by id
      for update)`);
  return result.rowCount ?? 0;
}

/** Contact history events that produce webhooks, and what they become. */
function contactWebhookType(
  kind: ContactEventKind,
  metadata: Record<string, unknown> | undefined,
): WebhookEventType | null {
  switch (kind) {
    case 'created':
      return 'contact.created';
    case 'updated':
    case 'tags_changed':
      return 'contact.updated';
    case 'subscribed':
      return 'contact.subscribed';
    case 'unsubscribed':
      return 'contact.unsubscribed';
    case 'bounced':
      return 'email.bounced';
    case 'suppressed':
      return metadata?.reason === 'complaint' ? 'email.complained' : 'contact.updated';
    default:
      return null;
  }
}

export interface ContactEventForWebhook {
  contactId: string;
  kind: ContactEventKind;
  audienceId?: string | null;
  source: ConsentSource;
  metadata?: Record<string, unknown>;
}

/**
 * Webhooks for contact history events, called by `recordContactEvents`.
 * Imports produce none (an import of 100,000 rows would queue 100,000
 * deliveries per endpoint). A form's repeat submission ('updated' with
 * `submittedAgain`) changes nothing about the contact and produces none.
 */
export async function emitContactWebhooks(
  tx: Transaction,
  organisationId: string,
  events: readonly ContactEventForWebhook[],
): Promise<void> {
  const typed = events
    .filter((e) => e.source !== 'import' && !e.metadata?.submittedAgain)
    .map((e) => ({ event: e, type: contactWebhookType(e.kind, e.metadata) }))
    .filter((x): x is { event: ContactEventForWebhook; type: WebhookEventType } => !!x.type);
  if (typed.length === 0) return;
  const endpoints = await wantsAny(
    tx,
    organisationId,
    typed.map((t) => t.type),
  );
  if (!endpoints) return;
  const contacts = await loadApiContacts(
    tx,
    organisationId,
    typed.map((t) => t.event.contactId),
  );
  // One contact.updated per contact per call: a change and its tags arrive together.
  const seenUpdates = new Set<string>();
  const out: WebhookEventInput[] = [];
  for (const { event, type } of typed) {
    const contact = contacts.get(event.contactId);
    if (!contact) continue;
    if (type === 'contact.updated') {
      if (seenUpdates.has(event.contactId)) continue;
      seenUpdates.add(event.contactId);
    }
    const data: Record<string, unknown> = { contact };
    if (type === 'contact.updated') {
      const fields = event.metadata?.fields;
      if (Array.isArray(fields)) data.changed = fields;
      if (event.kind === 'tags_changed') data.changed = ['tags'];
    }
    if (type === 'contact.subscribed' || type === 'contact.unsubscribed') {
      data.audienceId = event.audienceId ?? null;
      data.source = event.source;
    }
    if (type === 'email.bounced' || type === 'email.complained') {
      const campaignId = event.metadata?.campaignId;
      data.campaignId = typeof campaignId === 'string' ? campaignId : null;
    }
    out.push({ type, data });
  }
  await emitWebhookEvents(tx, organisationId, out, endpoints);
}
