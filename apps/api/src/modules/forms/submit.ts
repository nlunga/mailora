/**
 * What a form submission and a confirmation do (ADR-0014). Both run inside
 * the organisation's tenant context, in one transaction each.
 *
 * Rules that protect people from strangers typing their address:
 * - A known contact's name and fields are only filled in when empty.
 * - Someone who unsubscribed from the audience is subscribed again only by
 *   confirming from their inbox, whatever the double opt-in setting (AUD-045).
 * - At most one confirmation email per address and audience per
 *   FORM_LIMITS.confirmationCooldownHours; none to bounced or suppressed
 *   addresses.
 * - The visitor sees the same answer whatever the address's state.
 */
import { sql } from 'drizzle-orm';
import { reserveContacts } from '../billing/entitlements.js';
import {
  CONFIRMATION_REQUIRED_MESSAGE,
  FORM_LIMITS,
  validateSubmission,
  type FormContent,
  type PublicSubmitResult,
} from '@mailora/shared';
import type { Database, Transaction } from '../../db/client.js';
import { withTenant } from '../../db/tenant.js';
import { QUEUES, type JobSender, type PlatformEmailJob } from '../../jobs/queue.js';
import { transactionExecutor } from '../../jobs/tx-executor.js';
import { AppError, isUniqueViolation } from '../../lib/errors.js';
import { emitWebhookEvents } from '../webhooks/emit.js';
import {
  emailHash,
  isOnSuppressionList,
  recordContactEvents,
  type EventContext,
  type EventInput,
} from '../contacts/service.js';
import { customFieldDefinitions, type FormRow } from './service.js';

export interface SubmitDeps {
  db: Database;
  jobs: JobSender;
}

/** Which counter of today's form_daily_stats row to add to. */
type StatColumn = 'views' | 'submissions' | 'new_contacts' | 'confirmations';

export async function bumpFormStat(
  tx: Transaction,
  organisationId: string,
  formId: string,
  column: StatColumn,
  by = 1,
): Promise<void> {
  const col = sql.identifier(column);
  await tx.execute(sql`
    insert into form_daily_stats (organisation_id, form_id, day, ${col})
    values (${organisationId}, ${formId}, (now() at time zone 'utc')::date, ${by})
    on conflict (form_id, day) do update set ${col} = form_daily_stats.${col} + excluded.${col}`);
}

const formUnavailable = () =>
  new AppError(404, 'FORM_UNAVAILABLE', 'This form is not available any more.');

type ContactRow = {
  id: string;
  first_name: string | null;
  last_name: string | null;
  attributes: Record<string, unknown>;
  email_status: 'active' | 'bounced' | 'suppressed';
};

const isBlank = (v: unknown) => v === undefined || v === null || v === '';

export async function submitForm(
  deps: SubmitDeps,
  input: {
    organisationId: string;
    formId: string;
    body: Record<string, unknown>;
    ipAddress: string | null;
  },
): Promise<PublicSubmitResult> {
  const { organisationId, formId } = input;
  return withTenant(deps.db, { organisationId, userId: null }, async (tx) => {
    const [form] = (
      await tx.execute<FormRow>(sql`
        select * from forms
        where organisation_id = ${organisationId} and id = ${formId} and status = 'published'`)
    ).rows;
    if (!form?.audience_id) throw formUnavailable();
    const [audience] = (
      await tx.execute<{ id: string; double_opt_in: boolean }>(sql`
        select id, double_opt_in from audiences
        where organisation_id = ${organisationId} and id = ${form.audience_id}`)
    ).rows;
    if (!audience) throw formUnavailable();

    const customFields = await customFieldDefinitions(tx, organisationId);
    const valid = validateSubmission(form.fields, customFields, input.body);
    if (!valid.ok) {
      throw new AppError(
        400,
        'VALIDATION_FAILED',
        'Check the highlighted fields.',
        valid.fieldErrors,
      );
    }

    const ctx: EventContext = { organisationId, actorUserId: null, ipAddress: input.ipAddress };
    const formMeta = { formId: form.id, formName: form.name };
    const events: EventInput[] = [];

    // ---- The contact: create, or fill in what is empty ----------------------
    const findContact = async () =>
      (
        await tx.execute<ContactRow>(sql`
          select id, first_name, last_name, attributes, email_status from contacts
          where organisation_id = ${organisationId} and email = ${valid.email}
          for update`)
      ).rows[0];
    let contact = await findContact();
    let created = false;
    if (!contact) {
      // An address that unsubscribed, bounced or was suppressed before it was
      // deleted comes back suppressed (AUD-046).
      const listed = await isOnSuppressionList(tx, organisationId, valid.email);
      // The plan's contact limit (ADR-0016). The visitor gets the same answer
      // as for an address that is already a contact, so the form never tells
      // anyone whether an address is on the list; the sign-up is dropped and
      // the owners have had the 100% usage email.
      const room = await reserveContacts(tx, organisationId, 1);
      if (room.allowed < 1) {
        return submitAnswer(form.content, audience.double_opt_in);
      }
      try {
        contact = await tx.transaction(
          async (sp) =>
            (
              await sp.execute<ContactRow>(sql`
                insert into contacts
                  (organisation_id, email, first_name, last_name, attributes,
                   email_status, email_status_changed_at)
                values (${organisationId}, ${valid.email}, ${valid.firstName}, ${valid.lastName},
                        ${JSON.stringify(valid.attributes)}::jsonb,
                        ${listed ? 'suppressed' : 'active'}, ${listed ? sql`now()` : null})
                returning id, first_name, last_name, attributes, email_status`)
            ).rows[0]!,
        );
        created = true;
        events.push({ contactId: contact.id, kind: 'created', source: 'form', metadata: formMeta });
        if (listed) {
          events.push({
            contactId: contact.id,
            kind: 'suppressed',
            source: 'system',
            metadata: { reason: 'On your suppression list' },
          });
        }
      } catch (err) {
        // Two submissions for a new address at once: the other one created it.
        if (!isUniqueViolation(err, 'contacts_org_email_key')) throw err;
        contact = await findContact();
        if (!contact) throw err;
      }
    }
    if (!created) {
      const changes: string[] = [];
      const firstName = isBlank(contact.first_name) && valid.firstName ? valid.firstName : null;
      const lastName = isBlank(contact.last_name) && valid.lastName ? valid.lastName : null;
      if (firstName) changes.push('first_name');
      if (lastName) changes.push('last_name');
      const fill: Record<string, unknown> = {};
      for (const [id, value] of Object.entries(valid.attributes)) {
        if (isBlank(contact.attributes[id])) {
          fill[id] = value;
          changes.push(id);
        }
      }
      if (changes.length > 0) {
        await tx.execute(sql`
          update contacts set
            first_name = coalesce(${firstName}, first_name),
            last_name = coalesce(${lastName}, last_name),
            attributes = attributes || ${JSON.stringify(fill)}::jsonb,
            updated_at = now()
          where organisation_id = ${organisationId} and id = ${contact.id}`);
        events.push({
          contactId: contact.id,
          kind: 'updated',
          source: 'form',
          metadata: { ...formMeta, filledIn: changes.length },
          trigger: { fields: changes },
        });
      }
    }
    const contactId = contact.id;

    // ---- Tags ----------------------------------------------------------------
    if (form.tag_ids.length > 0) {
      const added = (
        await tx.execute<{ tag_id: string }>(sql`
          insert into contact_tags (organisation_id, contact_id, tag_id)
          select ${organisationId}, ${contactId}, t.id from tags t
          where t.organisation_id = ${organisationId}
            and t.id = any(${`{${form.tag_ids.join(',')}}`}::uuid[])
          on conflict do nothing
          returning tag_id`)
      ).rows.map((r) => r.tag_id);
      if (added.length > 0) {
        events.push({
          contactId,
          kind: 'tags_changed',
          source: 'form',
          metadata: { ...formMeta, added: added.length },
          trigger: { tagIdsAdded: added },
        });
      }
    }

    // ---- Subscription -------------------------------------------------------
    const [membership] = (
      await tx.execute<{
        status: 'subscribed' | 'pending' | 'unsubscribed';
        unsubscribed_at: Date | null;
      }>(sql`
        select status, unsubscribed_at from audience_memberships
        where organisation_id = ${organisationId} and audience_id = ${audience.id}
          and contact_id = ${contactId}
        for update`)
    ).rows;
    const consent = { ...formMeta, consentText: form.content.consentText };

    if (membership?.status === 'subscribed') {
      // Already subscribed: nothing to confirm, and no automation starts:
      // anyone can type a subscriber's address (AUD-219). History only.
      events.push({
        contactId,
        kind: 'updated',
        audienceId: audience.id,
        source: 'form',
        metadata: { ...formMeta, submittedAgain: true },
      });
    } else if (
      !audience.double_opt_in &&
      !membership?.unsubscribed_at &&
      membership?.status !== 'unsubscribed'
    ) {
      await setMembership(tx, organisationId, audience.id, contactId, 'subscribed');
      events.push({
        contactId,
        kind: 'subscribed',
        audienceId: audience.id,
        source: 'form',
        metadata: { ...consent, ...(membership ? { from: membership.status } : {}) },
        trigger: { formId: form.id },
      });
    } else {
      // Needs the person's own confirmation. An unsubscribed membership stays
      // unsubscribed until they confirm (a stranger cannot change it).
      if (!membership) {
        await setMembership(tx, organisationId, audience.id, contactId, 'pending');
        events.push({
          contactId,
          kind: 'pending',
          audienceId: audience.id,
          source: 'form',
          metadata: consent,
        });
      }
      if (contact.email_status === 'active') {
        await createConfirmation(deps, tx, {
          organisationId,
          form,
          audienceId: audience.id,
          contactId,
          email: valid.email,
        });
      }
    }

    await recordContactEvents(tx, ctx, events);
    await bumpFormStat(tx, organisationId, form.id, 'submissions');
    await emitWebhookEvents(tx, organisationId, [
      {
        type: 'form.submitted',
        data: {
          form: { id: form.public_id, name: form.name },
          contact: { id: contactId, email: valid.email },
          newContact: created,
          audienceId: audience.id,
        },
      },
    ]);
    if (created) await bumpFormStat(tx, organisationId, form.id, 'new_contacts');

    return submitAnswer(form.content, audience.double_opt_in);
  });
}

/**
 * The visitor's answer: the same for every address (ADR-0014), and for a
 * bot caught by the honeypot (AUD-222). Depends only on the form and on the
 * audience's double opt-in setting.
 */
export function submitAnswer(content: FormContent, doubleOptIn: boolean): PublicSubmitResult {
  const success = content.successMessage;
  return {
    ok: true,
    message: doubleOptIn ? `${success} ${CONFIRMATION_REQUIRED_MESSAGE}` : success,
    confirmationRequired: doubleOptIn,
    redirectUrl: content.afterSubmit === 'redirect' ? content.redirectUrl : null,
  };
}

async function setMembership(
  tx: Transaction,
  organisationId: string,
  audienceId: string,
  contactId: string,
  status: 'subscribed' | 'pending',
): Promise<void> {
  await tx.execute(sql`
    insert into audience_memberships
      (organisation_id, audience_id, contact_id, status, source, status_changed_at, subscribed_at)
    values (${organisationId}, ${audienceId}, ${contactId}, ${status}, 'form', now(),
            ${status === 'subscribed' ? sql`now()` : null})
    on conflict (audience_id, contact_id) do update set
      status = excluded.status, source = 'form', status_changed_at = now(),
      subscribed_at = coalesce(excluded.subscribed_at, audience_memberships.subscribed_at)`);
}

/** A confirmation row and its email job, unless one went out recently. */
async function createConfirmation(
  deps: SubmitDeps,
  tx: Transaction,
  input: {
    organisationId: string;
    form: FormRow;
    audienceId: string;
    contactId: string;
    email: string;
  },
): Promise<void> {
  const { organisationId, form, audienceId, contactId } = input;
  // One email per address per organisation per cooldown, whichever audience
  // (AUD-217): many audiences and forms must not multiply the email.
  const recent = (
    await tx.execute(sql`
      select 1 from form_confirmations
      where organisation_id = ${organisationId} and contact_id = ${contactId}
        and created_at > now() - make_interval(hours => ${FORM_LIMITS.confirmationCooldownHours})
      limit 1`)
  ).rows.length;
  if (recent) return;
  // And a ceiling per address per day across every organisation (AUD-217).
  const [claim] = (
    await tx.execute<{ ok: boolean }>(sql`
      select app_claim_form_confirmation(${emailHash(input.email)},
                                         ${FORM_LIMITS.confirmationsPerAddressPerDay}) as ok`)
  ).rows;
  if (!claim?.ok) return;
  const [row] = (
    await tx.execute<{ id: string }>(sql`
      insert into form_confirmations
        (organisation_id, form_id, contact_id, audience_id, form_name, consent_text, expires_at)
      values (${organisationId}, ${form.id}, ${contactId}, ${audienceId}, ${form.name},
              ${form.content.consentText},
              now() + make_interval(days => ${FORM_LIMITS.confirmationDays}))
      returning id`)
  ).rows;
  const job: PlatformEmailJob = {
    kind: 'form-confirmation',
    organisationId,
    confirmationId: row!.id,
  };
  // Enqueued in the same transaction: no email for a submission that rolled back.
  await deps.jobs.send(QUEUES.platformEmail.name, job, { db: transactionExecutor(tx) });
}

export type ConfirmOutcome = 'confirmed' | 'already_confirmed' | 'expired' | 'invalid';

/** Confirm a double opt-in. Repeating it is harmless. */
export async function confirmSubscription(
  db: Database,
  input: { organisationId: string; confirmationId: string; ipAddress: string | null },
): Promise<{ outcome: ConfirmOutcome; organisationName: string }> {
  const { organisationId } = input;
  return withTenant(db, { organisationId, userId: null }, async (tx) => {
    const [row] = (
      await tx.execute<{
        id: string;
        form_id: string | null;
        form_name: string;
        consent_text: string;
        contact_id: string;
        audience_id: string;
        confirmed_at: Date | null;
        expired: boolean;
        organisation_name: string;
      }>(sql`
        select fc.id, fc.form_id, fc.form_name, fc.consent_text, fc.contact_id, fc.audience_id,
               fc.confirmed_at, fc.expires_at <= now() as expired, o.name as organisation_name
        from form_confirmations fc
        join organisations o on o.id = fc.organisation_id
        where fc.organisation_id = ${organisationId} and fc.id = ${input.confirmationId}
        for update of fc`)
    ).rows;
    if (!row) return { outcome: 'invalid', organisationName: '' };
    const organisationName = row.organisation_name;
    if (row.confirmed_at) return { outcome: 'already_confirmed', organisationName };
    if (row.expired) return { outcome: 'expired', organisationName };

    // Contact first, then membership: the order submissions lock in (AUD-220).
    await tx.execute(sql`
      select 1 from contacts
      where organisation_id = ${organisationId} and id = ${row.contact_id}
      for update`);
    const [membership] = (
      await tx.execute<{ status: string }>(sql`
        select status from audience_memberships
        where organisation_id = ${organisationId} and audience_id = ${row.audience_id}
          and contact_id = ${row.contact_id}
        for update`)
    ).rows;
    await tx.execute(sql`
      update form_confirmations set confirmed_at = now()
      where organisation_id = ${organisationId} and id = ${row.id}`);
    if (membership?.status !== 'subscribed') {
      await setMembership(tx, organisationId, row.audience_id, row.contact_id, 'subscribed');
      await recordContactEvents(
        tx,
        { organisationId, actorUserId: null, ipAddress: input.ipAddress },
        [
          {
            contactId: row.contact_id,
            kind: 'subscribed',
            audienceId: row.audience_id,
            source: 'form',
            metadata: {
              formId: row.form_id,
              formName: row.form_name,
              consentText: row.consent_text,
              confirmed: 'double_opt_in',
              ...(membership ? { from: membership.status } : {}),
            },
            ...(row.form_id ? { trigger: { formId: row.form_id } } : {}),
          },
        ],
      );
    }
    if (row.form_id) await bumpFormStat(tx, organisationId, row.form_id, 'confirmations');
    return { outcome: 'confirmed', organisationName };
  });
}
