/**
 * Outbound webhook delivery (ADR-0015). Each tick takes due deliveries across
 * organisations (`app_due_webhook_deliveries`: at most 10 per endpoint and
 * per organisation a round, interleaved), claims each in its organisation
 * with a 60-second lease, sends it outside the transaction with the SSRF-safe
 * sender, and records the outcome.
 *
 * - 2xx: succeeded. Anything else is retried after 1 m, 5 m, 30 m, 2 h, 6 h
 *   and 24 h (7 attempts), except an address that can never work (not https,
 *   private network), which fails at once.
 * - 50 failed attempts in a row disable the endpoint and fail what is pending.
 */
import { sql } from 'drizzle-orm';
import { INTEGRATION_LIMITS, WEBHOOK_RETRY_SECONDS } from '@mailora/shared';
import type { Database } from '../db/client.js';
import { withTenant } from '../db/tenant.js';
import { recordAudit } from '../lib/audit.js';
import type { SecretBox } from '../lib/secret-box.js';
import { OUTBOUND_LIMITS, type OutboundLimit } from '../lib/rate-store.js';
import type { WebhookRequest, WebhookResult } from '../modules/automations/webhook.js';
import { WEBHOOK_ENDPOINT_CONTEXT } from '../modules/webhooks/emit.js';

export interface WebhookDeliveryDeps {
  db: Database;
  secretBox: SecretBox;
  sendWebhook: (request: WebhookRequest) => Promise<WebhookResult>;
  /** Whether a request may go to this address now (AUD-203); absent, always. */
  outboundLimit?: OutboundLimit;
  concurrency?: number;
  /** Ids and error names only. */
  onError?: (err: unknown, context: { deliveryId: number }) => void;
}

export const WEBHOOK_MAX_ATTEMPTS = WEBHOOK_RETRY_SECONDS.length + 1;
const LEASE_SECONDS = 60;
const ROUND_LIMIT = 200;
/** A tick stops starting new rounds after this long. */
const TICK_BUDGET_MS = 45_000;

type Claimed = {
  id: number;
  event_id: string;
  payload: unknown;
  attempts: number;
  endpoint_id: string;
  url: string;
  secret_enc: string;
};

async function claim(db: Database, organisationId: string, id: number): Promise<Claimed | null> {
  return withTenant(db, { organisationId, userId: null }, async (tx) => {
    // A row out of attempts can only be due again if its last attempt was
    // never recorded (a crash after the claim): it fails instead of being
    // tried forever (AUD-244).
    await tx.execute(sql`
      update webhook_deliveries
      set status = 'failed', next_attempt_at = null,
          error = coalesce(error, 'Not sent: the last attempt did not finish.')
      where organisation_id = ${organisationId} and id = ${id}
        and status = 'pending' and next_attempt_at <= now()
        and attempts >= ${WEBHOOK_MAX_ATTEMPTS}`);
    const [row] = (
      await tx.execute<Claimed>(sql`
        update webhook_deliveries d
        set attempts = d.attempts + 1,
            next_attempt_at = now() + make_interval(secs => ${LEASE_SECONDS})
        from webhook_endpoints e
        where d.organisation_id = ${organisationId} and d.id = ${id}
          and d.status = 'pending' and d.next_attempt_at <= now()
          and e.organisation_id = d.organisation_id and e.id = d.endpoint_id
          and e.status = 'active'
        returning d.id, d.event_id, d.payload, d.attempts, e.id as endpoint_id, e.url, e.secret_enc`)
    ).rows;
    return row ?? null;
  });
}

async function record(
  db: Database,
  organisationId: string,
  c: Claimed,
  result: WebhookResult,
  durationMs: number,
): Promise<'succeeded' | 'retrying' | 'failed'> {
  return withTenant(db, { organisationId, userId: null }, async (tx) => {
    if (result.ok) {
      await tx.execute(sql`
        update webhook_deliveries
        set status = 'succeeded', next_attempt_at = null, delivered_at = now(),
            response_status = ${result.status}, error = null, duration_ms = ${durationMs}
        where organisation_id = ${organisationId} and id = ${c.id}`);
      await tx.execute(sql`
        update webhook_endpoints
        set consecutive_failures = 0, last_success_at = now()
        where organisation_id = ${organisationId} and id = ${c.endpoint_id}`);
      return 'succeeded';
    }
    // No HTTP status and not worth retrying: the address itself is unusable.
    const hopeless = !result.retry && result.status === undefined;
    const final = hopeless || c.attempts >= WEBHOOK_MAX_ATTEMPTS;
    const delay = WEBHOOK_RETRY_SECONDS[Math.min(c.attempts, WEBHOOK_RETRY_SECONDS.length) - 1];
    await tx.execute(sql`
      update webhook_deliveries
      set status = ${final ? 'failed' : 'pending'},
          next_attempt_at = ${final ? null : sql`now() + make_interval(secs => ${delay ?? 60})`},
          response_status = ${result.status ?? null}, error = ${result.detail.slice(0, 300)},
          duration_ms = ${durationMs}
      where organisation_id = ${organisationId} and id = ${c.id}`);
    const [endpoint] = (
      await tx.execute<{ consecutive_failures: number }>(sql`
        update webhook_endpoints set consecutive_failures = consecutive_failures + 1
        where organisation_id = ${organisationId} and id = ${c.endpoint_id}
        returning consecutive_failures`)
    ).rows;
    if (endpoint && endpoint.consecutive_failures >= INTEGRATION_LIMITS.endpointFailuresToDisable) {
      const reason =
        `Turned off after ${endpoint.consecutive_failures} failed attempts in a row. Last error: ${result.detail}`.slice(
          0,
          300,
        );
      const disabled = await tx.execute(sql`
        update webhook_endpoints set status = 'disabled', disabled_reason = ${reason}
        where organisation_id = ${organisationId} and id = ${c.endpoint_id} and status = 'active'`);
      if ((disabled.rowCount ?? 0) > 0) {
        await tx.execute(sql`
          update webhook_deliveries
          set status = 'failed', next_attempt_at = null,
              error = 'Not sent: the endpoint was turned off.'
          where id in (
            -- In id order, like contact erasure (AUD-234 review).
            select id from webhook_deliveries
            where organisation_id = ${organisationId} and endpoint_id = ${c.endpoint_id}
              and status = 'pending'
            order by id
            for update)`);
        await recordAudit(tx, {
          organisationId,
          actorUserId: null,
          action: 'webhook.auto_disabled',
          targetType: 'webhook_endpoint',
          targetId: c.endpoint_id,
          metadata: { consecutiveFailures: endpoint.consecutive_failures },
        });
      }
    }
    return final ? 'failed' : 'retrying';
  });
}

async function deliverOne(
  deps: WebhookDeliveryDeps,
  organisationId: string,
  id: number,
): Promise<'succeeded' | 'retrying' | 'failed' | 'skipped' | 'held'> {
  const c = await claim(deps.db, organisationId, id);
  if (!c) return 'skipped';
  let secret: string;
  try {
    secret = deps.secretBox.open(
      c.secret_enc,
      WEBHOOK_ENDPOINT_CONTEXT(organisationId, c.endpoint_id),
    );
  } catch {
    // Retrying cannot help (e.g. after a data key change): fail it, and count
    // it against the endpoint so a broken one turns off (AUD-244).
    return record(
      deps.db,
      organisationId,
      c,
      {
        ok: false,
        retry: false,
        detail: 'The signing secret could not be read. Make a new secret for this webhook.',
      },
      0,
    );
  }
  // Too many requests to this host just now: give the attempt back and try
  // again shortly, without counting a failure against the endpoint (AUD-203).
  if (deps.outboundLimit && !(await deps.outboundLimit(organisationId, c.url))) {
    await withTenant(deps.db, { organisationId, userId: null }, (tx) =>
      tx.execute(sql`
        update webhook_deliveries
        set attempts = attempts - 1,
            next_attempt_at = now() + make_interval(secs => ${OUTBOUND_LIMITS.holdSeconds}),
            error = 'Waiting: many requests went to this address in the last minute. Sending again shortly.'
        where organisation_id = ${organisationId} and id = ${c.id} and status = 'pending'`),
    );
    return 'held';
  }
  const started = performance.now();
  let result: WebhookResult;
  try {
    result = await deps.sendWebhook({
      url: c.url,
      body: JSON.stringify(c.payload),
      secret,
      idempotencyKey: c.event_id,
      webhookId: c.event_id,
    });
  } catch {
    result = { ok: false, retry: true, detail: 'The request could not be sent.' };
  }
  return record(deps.db, organisationId, c, result, Math.round(performance.now() - started));
}

export interface WebhookTickOutcome {
  succeeded: number;
  retrying: number;
  failed: number;
  errors: number;
  /** Held back by the per-host limit (AUD-203). */
  held: number;
}

export async function handleWebhookTick(deps: WebhookDeliveryDeps): Promise<WebhookTickOutcome> {
  const out: WebhookTickOutcome = { succeeded: 0, retrying: 0, failed: 0, held: 0, errors: 0 };
  const started = Date.now();
  const concurrency = Math.max(1, Math.min(deps.concurrency ?? 4, 16));
  while (Date.now() - started < TICK_BUDGET_MS) {
    const due = (
      await deps.db.execute<{ organisation_id: string; delivery_id: number }>(
        sql`select organisation_id, delivery_id from app_due_webhook_deliveries(${ROUND_LIMIT})`,
      )
    ).rows;
    if (due.length === 0) break;
    let next = 0;
    let progressed = 0;
    const lane = async () => {
      while (next < due.length) {
        const d = due[next++]!;
        try {
          const r = await deliverOne(deps, d.organisation_id, Number(d.delivery_id));
          if (r !== 'skipped') {
            out[r] += 1;
            progressed += 1;
          }
        } catch (err) {
          out.errors += 1;
          deps.onError?.(err, { deliveryId: Number(d.delivery_id) });
        }
      }
    };
    await Promise.all(Array.from({ length: concurrency }, lane));
    // Everything was claimed elsewhere or failed: leave it to the next tick.
    if (progressed === 0) break;
  }
  return out;
}
