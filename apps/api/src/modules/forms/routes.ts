/**
 * Forms API for the team (brief §14, ADR-0014). Reading needs
 * `contacts:read`; changing needs `contacts:write`, because a published form
 * creates contacts and subscriptions.
 */
import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  FORM_LIMITS,
  formInputSchema,
  type FormDayStats,
  type FormDetail,
  type FormStats,
  type FormSummary,
} from '@mailora/shared';
import { recordAudit } from '../../lib/audit.js';
import { AppError, isUniqueViolation, notFound, parseInput } from '../../lib/errors.js';
import { clientMeta, requireAuth } from '../../lib/http.js';
import { inActiveOrganisation } from '../../lib/organisation-scope.js';
import { lockForLimit } from '../contacts/service.js';
import { checkReferences, loadForm, newPublicId, toDetail } from './service.js';

const idParams = z.object({ id: z.uuid() });
const saveSchema = z.object({
  form: z.unknown(),
  revision: z.number().int().min(0),
});
const statsQuery = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) });

const formNotFound = () => notFound('Form not found.');
const conflict = () =>
  new AppError(
    409,
    'REVISION_CONFLICT',
    'This form was changed elsewhere. Reload to see the latest version.',
  );
const audienceNeeded = () =>
  new AppError(400, 'VALIDATION_FAILED', 'Choose the audience people subscribe to.', {
    audienceId: ['Choose an audience'],
  });

export async function formRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/forms', async (request) => {
    const auth = await requireAuth(request);
    return inActiveOrganisation(
      app.db,
      auth,
      'contacts:read',
      async ({ tx, organisationId }): Promise<FormSummary[]> => {
        const rows = (
          await tx.execute<{
            id: string;
            name: string;
            kind: FormSummary['kind'];
            status: FormSummary['status'];
            public_id: string;
            audience_id: string | null;
            audience_name: string | null;
            views: number;
            submissions: number;
            updated_at: Date | string;
          }>(sql`
            select f.id, f.name, f.kind, f.status, f.public_id, f.audience_id,
                   au.name as audience_name, f.updated_at,
                   coalesce(s.views, 0)::int as views, coalesce(s.submissions, 0)::int as submissions
            from forms f
            left join audiences au on au.organisation_id = f.organisation_id and au.id = f.audience_id
            left join lateral (
              select sum(views) as views, sum(submissions) as submissions
              from form_daily_stats d
              where d.organisation_id = f.organisation_id and d.form_id = f.id
                and d.day > (now() at time zone 'utc')::date - 30
            ) s on true
            where f.organisation_id = ${organisationId}
            order by f.updated_at desc`)
        ).rows;
        return rows.map((r) => ({
          id: r.id,
          name: r.name,
          kind: r.kind,
          status: r.status,
          publicId: r.public_id,
          audienceId: r.audience_id,
          audienceName: r.audience_name,
          views: r.views,
          submissions: r.submissions,
          updatedAt: new Date(r.updated_at).toISOString(),
        }));
      },
    );
  });

  app.post('/api/forms', async (request, reply) => {
    const auth = await requireAuth(request);
    const form = parseInput(formInputSchema, request.body);
    const id = await inActiveOrganisation(
      app.db,
      auth,
      'contacts:write',
      async ({ tx, organisationId }) => {
        await lockForLimit(tx, organisationId, 'forms');
        const [{ n } = { n: 0 }] = (
          await tx.execute<{ n: number }>(
            sql`select count(*)::int as n from forms where organisation_id = ${organisationId}`,
          )
        ).rows;
        if (n >= FORM_LIMITS.forms) {
          throw new AppError(
            409,
            'LIMIT_REACHED',
            `An organisation can have at most ${FORM_LIMITS.forms} forms.`,
          );
        }
        await checkReferences(tx, organisationId, form);
        // A collision of 95-bit random ids is not expected; retry once anyway.
        for (let attempt = 0; ; attempt += 1) {
          try {
            const [created] = (
              await tx.execute<{ id: string }>(sql`
                insert into forms
                  (organisation_id, public_id, name, kind, audience_id, tag_ids, fields, content,
                   style, popup, allowed_domains, created_by_user_id, updated_by_user_id)
                values (${organisationId}, ${newPublicId()}, ${form.name}, ${form.kind},
                        ${form.audienceId}, ${pgUuidArray(form.tagIds)}::uuid[],
                        ${JSON.stringify(form.fields)}::jsonb, ${JSON.stringify(form.content)}::jsonb,
                        ${JSON.stringify(form.style)}::jsonb, ${JSON.stringify(form.popup)}::jsonb,
                        ${pgTextArray(form.allowedDomains)}::text[], ${auth.user.id}, ${auth.user.id})
                returning id`)
            ).rows;
            await recordAudit(tx, {
              organisationId,
              actorUserId: auth.user.id,
              action: 'form.created',
              targetType: 'form',
              targetId: created!.id,
              metadata: { kind: form.kind },
              ipAddress: clientMeta(request).ipAddress,
            });
            return created!.id;
          } catch (err) {
            if (attempt === 0 && isUniqueViolation(err, 'forms_public_id_key')) continue;
            throw err;
          }
        }
      },
    );
    reply.code(201);
    return { id };
  });

  app.get('/api/forms/:id', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    return inActiveOrganisation(
      app.db,
      auth,
      'contacts:read',
      async ({ tx, organisationId }): Promise<FormDetail> => {
        const row = await loadForm(tx, organisationId, id);
        if (!row) throw formNotFound();
        return toDetail(row);
      },
    );
  });

  app.put('/api/forms/:id', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const body = parseInput(saveSchema, request.body);
    const form = parseInput(formInputSchema, body.form);
    return inActiveOrganisation(
      app.db,
      auth,
      'contacts:write',
      async ({ tx, organisationId }): Promise<FormDetail> => {
        const row = await loadForm(tx, organisationId, id, { lock: true });
        if (!row) throw formNotFound();
        if (row.revision !== body.revision) throw conflict();
        // A live form keeps subscribing people somewhere.
        if (row.status === 'published' && !form.audienceId) throw audienceNeeded();
        await checkReferences(tx, organisationId, form);
        await tx.execute(sql`
          update forms set
            name = ${form.name}, kind = ${form.kind}, audience_id = ${form.audienceId},
            tag_ids = ${pgUuidArray(form.tagIds)}::uuid[],
            fields = ${JSON.stringify(form.fields)}::jsonb,
            content = ${JSON.stringify(form.content)}::jsonb,
            style = ${JSON.stringify(form.style)}::jsonb,
            popup = ${JSON.stringify(form.popup)}::jsonb,
            allowed_domains = ${pgTextArray(form.allowedDomains)}::text[],
            revision = revision + 1, updated_by_user_id = ${auth.user.id}, updated_at = now()
          where organisation_id = ${organisationId} and id = ${id}`);
        // Field names only: what changed on a form that may be live (AUD-218).
        const before = toDetail(row);
        const changed = (Object.keys(form) as Array<keyof typeof form>).filter(
          (k) => stableJson(before[k]) !== stableJson(form[k]),
        );
        if (changed.length > 0) {
          await recordAudit(tx, {
            organisationId,
            actorUserId: auth.user.id,
            action: 'form.updated',
            targetType: 'form',
            targetId: id,
            metadata: { fields: changed, live: row.status === 'published' },
            ipAddress: clientMeta(request).ipAddress,
          });
        }
        return toDetail((await loadForm(tx, organisationId, id))!);
      },
    );
  });

  for (const action of ['publish', 'unpublish'] as const) {
    app.post(`/api/forms/:id/${action}`, async (request) => {
      const auth = await requireAuth(request);
      const { id } = parseInput(idParams, request.params);
      return inActiveOrganisation(
        app.db,
        auth,
        'contacts:write',
        async ({ tx, organisationId }): Promise<FormDetail> => {
          const row = await loadForm(tx, organisationId, id, { lock: true });
          if (!row) throw formNotFound();
          if (action === 'publish') {
            if (!row.audience_id) throw audienceNeeded();
            // Saved before the field or tag was deleted: check again.
            await checkReferences(tx, organisationId, {
              ...toDetail(row),
            });
          }
          const status = action === 'publish' ? 'published' : 'draft';
          if (row.status !== status) {
            await tx.execute(sql`
              update forms set status = ${status},
                published_at = ${action === 'publish' ? sql`now()` : sql`published_at`},
                updated_by_user_id = ${auth.user.id}, updated_at = now()
              where organisation_id = ${organisationId} and id = ${id}`);
            await recordAudit(tx, {
              organisationId,
              actorUserId: auth.user.id,
              action: `form.${action}ed`,
              targetType: 'form',
              targetId: id,
              metadata: {},
              ipAddress: clientMeta(request).ipAddress,
            });
          }
          return toDetail((await loadForm(tx, organisationId, id))!);
        },
      );
    });
  }

  app.delete('/api/forms/:id', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    await inActiveOrganisation(app.db, auth, 'contacts:write', async ({ tx, organisationId }) => {
      const deleted = (
        await tx.execute(sql`
          delete from forms where organisation_id = ${organisationId} and id = ${id} returning id`)
      ).rows.length;
      if (!deleted) throw formNotFound();
      await recordAudit(tx, {
        organisationId,
        actorUserId: auth.user.id,
        action: 'form.deleted',
        targetType: 'form',
        targetId: id,
        metadata: {},
        ipAddress: clientMeta(request).ipAddress,
      });
    });
    reply.code(204);
  });

  app.get('/api/forms/:id/stats', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const { days } = parseInput(statsQuery, request.query);
    return inActiveOrganisation(
      app.db,
      auth,
      'contacts:read',
      async ({ tx, organisationId }): Promise<FormStats> => {
        if (!(await loadForm(tx, organisationId, id))) throw formNotFound();
        const rows = (
          await tx.execute<{
            day: string;
            views: number;
            submissions: number;
            new_contacts: number;
            confirmations: number;
          }>(sql`
            select g.day::text as day, coalesce(d.views, 0) as views,
                   coalesce(d.submissions, 0) as submissions,
                   coalesce(d.new_contacts, 0) as new_contacts,
                   coalesce(d.confirmations, 0) as confirmations
            from generate_series(
                   (now() at time zone 'utc')::date - ${days - 1}::int,
                   (now() at time zone 'utc')::date, interval '1 day') as g(day)
            left join form_daily_stats d
              on d.organisation_id = ${organisationId} and d.form_id = ${id} and d.day = g.day::date
            order by g.day`)
        ).rows;
        const list: FormDayStats[] = rows.map((r) => ({
          day: r.day.slice(0, 10),
          views: r.views,
          submissions: r.submissions,
          newContacts: r.new_contacts,
          confirmations: r.confirmations,
        }));
        const totals = list.reduce(
          (t, d) => ({
            views: t.views + d.views,
            submissions: t.submissions + d.submissions,
            newContacts: t.newContacts + d.newContacts,
            confirmations: t.confirmations + d.confirmations,
          }),
          { views: 0, submissions: 0, newContacts: 0, confirmations: 0 },
        );
        return { days: list, totals };
      },
    );
  });
}

/** A PostgreSQL array literal for validated UUIDs, passed as one bound parameter. */
export /** JSON with object keys sorted: jsonb does not keep key order. */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

function pgUuidArray(ids: readonly string[]): string {
  return `{${ids.join(',')}}`;
}

/** A PostgreSQL array literal for validated domains (letters, digits, dots, hyphens and `*`). */
export function pgTextArray(values: readonly string[]): string {
  return `{${values.map((v) => `"${v}"`).join(',')}}`;
}
