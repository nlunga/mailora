/**
 * Public form endpoints (ADR-0014). No session: these routes never read the
 * session cookie, so they sit on the origin check's cookieless paths and send
 * CORS headers for any origin, without credentials.
 *
 * - GET  /api/f/embed.js            the embed script.
 * - GET  /api/f/:publicId           the definition the script renders (+1 view, not with ?refresh=1).
 * - POST /api/f/:publicId/view      +1 view when a pop-up opens (its definition is fetched with ?refresh=1).
 * - POST /api/f/:publicId           submit (JSON, from the script).
 * - GET  /f/:publicId               the hosted page (+1 view).
 * - POST /f/:publicId               submit (form-encoded, from the hosted page).
 * - GET  /f/:publicId/thanks        the default thank-you page.
 * - GET  /f/confirm/:token          what the confirmation page shows.
 * - POST /f/confirm/:token          confirm. A GET never confirms: link scanners open links.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  CONFIRMATION_REQUIRED_MESSAGE,
  FORM_HONEYPOT_FIELD,
  FORM_LIMITS,
  FORM_PUBLIC_ID,
  FORM_TOKEN_FIELD,
  originAllowed,
  publicFields,
  type PublicForm,
  type PublicSubmitResult,
} from '@mailora/shared';
import { withTenant } from '../../db/tenant.js';
import { AppError } from '../../lib/errors.js';
import { databaseRateCounter } from '../../lib/rate-store.js';
import { quietRoute } from '../analytics/tracking-routes.js';
import { clientKey } from '../../lib/client-key.js';
import { hashToken } from '../auth/sessions.js';
import { checkFormToken, signFormToken } from './form-token.js';
import { pageCsp, renderFormPage, renderMessagePage, type PageForm } from './pages.js';
import { customFieldDefinitions, type FormRow } from './service.js';
import { bumpFormStat, confirmSubscription, submitAnswer, submitForm } from './submit.js';

const publicIdParams = z.object({ publicId: z.string().regex(FORM_PUBLIC_ID) });
const tokenParams = z.object({ token: z.string().min(20).max(100) });

const EMBED_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../public/form-embed.js',
);

const SUBMIT_BODY_LIMIT = 16 * 1024;

interface LoadedForm {
  organisationId: string;
  doubleOptIn: boolean;
  row: FormRow;
  page: PageForm;
}

const unavailable = () =>
  new AppError(404, 'FORM_UNAVAILABLE', 'This form is not available any more.');
/** The script fetches a fresh token (`?refresh=1`) and sends again once. */
const retry = () => new AppError(400, 'FORM_RETRY', 'Please try again.');

export async function formPublicRoutes(app: FastifyInstance): Promise<void> {
  const secret = app.config.UNSUBSCRIBE_SECRET;
  const appOrigin = app.config.appOrigin;
  const embedSource = readFileSync(EMBED_PATH, 'utf8');
  const embedEtag = `"${createHash('sha256').update(embedSource).digest('base64url').slice(0, 22)}"`;

  // Hourly ceilings the rate-limit plugin cannot express alongside its per-minute one.
  // Counted in the database, so the limits hold across API processes (AUD-228).
  const perIpHour = databaseRateCounter(app.db, 'form_ip', 30, 60 * 60 * 1000);
  const perFormHour = databaseRateCounter(
    app.db,
    'form',
    FORM_LIMITS.submissionsPerHour,
    60 * 60 * 1000,
  );

  // The hosted page posts a form. A name sent more than once (multiple choice)
  // becomes a list; fields with one answer read its last value.
  app.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'string', bodyLimit: SUBMIT_BODY_LIMIT },
    (_request, body, done) => {
      const params = new URLSearchParams(body as string);
      const out = new Map<string, string | string[]>();
      for (const [k, v] of params) {
        const before = out.get(k);
        if (before === undefined) out.set(k, v);
        else if (Array.isArray(before)) before.push(v);
        else out.set(k, [before, v]);
      }
      done(null, Object.fromEntries(out));
    },
  );

  // Public responses: readable cross-origin, never with credentials.
  app.addHook('onSend', async (request, reply) => {
    reply.header('cross-origin-resource-policy', 'cross-origin');
    if (request.url.startsWith('/api/f/')) reply.header('access-control-allow-origin', '*');
  });

  const ipKey = (request: FastifyRequest) => `form:${clientKey(request.ip)}`;
  const submitLimit = { max: 5, timeWindow: '1 minute', keyGenerator: ipKey };
  const viewLimit = { max: 60, timeWindow: '1 minute', keyGenerator: ipKey };
  const confirmLimit = { max: 10, timeWindow: '1 minute', keyGenerator: ipKey };

  async function load(publicId: string): Promise<LoadedForm | null> {
    const [found] = (
      await app.db.execute<{ organisation_id: string; form_id: string }>(
        sql`select organisation_id, form_id from app_public_form(${publicId})`,
      )
    ).rows;
    if (!found) return null;
    return withTenant(
      app.db,
      { organisationId: found.organisation_id, userId: null },
      async (tx) => {
        const [row] = (
          await tx.execute<FormRow & { organisation_name: string; double_opt_in: boolean }>(sql`
            select f.*, o.name as organisation_name, au.double_opt_in from forms f
            join organisations o on o.id = f.organisation_id
            join audiences au on au.organisation_id = f.organisation_id and au.id = f.audience_id
            where f.organisation_id = ${found.organisation_id} and f.id = ${found.form_id}
              and f.status = 'published'
              -- A suspended organisation's forms are gone until it is reactivated (ADR-0017).
              and o.status = 'active'`)
        ).rows;
        if (!row || !row.audience_id) return null;
        const custom = await customFieldDefinitions(tx, found.organisation_id);
        return {
          organisationId: found.organisation_id,
          doubleOptIn: row.double_opt_in,
          row,
          page: {
            publicId: row.public_id,
            kind: row.kind,
            heading: row.content.heading,
            intro: row.content.intro,
            imageUrl: row.content.imageUrl,
            fields: publicFields(row.fields, custom),
            buttonLabel: row.content.buttonLabel,
            consentText: row.content.consentText,
            privacyUrl: row.content.privacyUrl,
            style: row.style,
            organisationName: row.organisation_name,
          },
        };
      },
    );
  }

  const countView = (form: LoadedForm) =>
    withTenant(app.db, { organisationId: form.organisationId, userId: null }, (tx) =>
      bumpFormStat(tx, form.organisationId, form.row.id, 'views'),
    );

  /** Refused only when the browser names a site the form does not allow. */
  function checkOrigin(request: FastifyRequest, form: LoadedForm): void {
    const origin = request.headers.origin;
    if (typeof origin !== 'string' || origin === appOrigin) return;
    if (!originAllowed(origin, form.row.allowed_domains)) {
      throw new AppError(403, 'ORIGIN_NOT_ALLOWED', 'This form cannot be used on this website.');
    }
  }

  /**
   * The checks every submission passes before any database write. Returns
   * 'honeypot' when a bot filled the hidden field: it gets a normal-looking
   * answer and nothing is stored.
   */
  async function screen(
    request: FastifyRequest,
    form: LoadedForm,
    body: Record<string, unknown>,
  ): Promise<'ok' | 'honeypot'> {
    if (!(await perIpHour.take(clientKey(request.ip))).allowed) {
      throw new AppError(429, 'RATE_LIMITED', 'Too many sign-ups from here. Try again later.');
    }
    checkOrigin(request, form);
    const hp = body[FORM_HONEYPOT_FIELD];
    if (typeof hp === 'string' ? hp.trim() !== '' : Array.isArray(hp)) return 'honeypot';
    const check = checkFormToken(secret, form.row.public_id, body[FORM_TOKEN_FIELD]);
    if (check !== 'ok') throw retry();
    if (!(await perFormHour.take(form.row.id)).allowed) {
      throw new AppError(429, 'RATE_LIMITED', 'This form is very busy. Try again later.');
    }
    return 'ok';
  }

  const fakeSuccess = (form: LoadedForm): PublicSubmitResult =>
    submitAnswer(form.row.content, form.doubleOptIn);

  // ---- The script and its JSON endpoints -----------------------------------

  app.get('/api/f/embed.js', { ...quietRoute }, async (request, reply) => {
    reply
      .header('content-type', 'application/javascript; charset=utf-8')
      .header('cache-control', 'public, max-age=3600')
      .header('etag', embedEtag);
    if (request.headers['if-none-match'] === embedEtag) return reply.code(304).send();
    return embedSource;
  });

  app.options('/api/f/:publicId', { ...quietRoute }, async (_request, reply) => {
    reply
      .header('access-control-allow-methods', 'GET, POST')
      .header('access-control-allow-headers', 'content-type')
      .header('access-control-max-age', '86400')
      .code(204)
      .send();
  });

  // Pop-ups count a view only when shown (AUD-223), not on every page load.
  app.post(
    '/api/f/:publicId/view',
    { ...quietRoute, config: { rateLimit: viewLimit } },
    async (request, reply) => {
      const { publicId } = parsePublicId(request.params);
      const form = await load(publicId);
      if (form) await countView(form);
      return reply.code(204).send();
    },
  );

  app.get(
    '/api/f/:publicId',
    { ...quietRoute, config: { rateLimit: viewLimit } },
    async (request, reply): Promise<PublicForm> => {
      const { publicId } = parsePublicId(request.params);
      const form = await load(publicId);
      if (!form) throw unavailable();
      // A refresh after FORM_RETRY is the same visitor: not another view.
      if ((request.query as { refresh?: unknown }).refresh !== '1') await countView(form);
      reply.header('cache-control', 'no-store');
      const p = form.page;
      return {
        id: p.publicId,
        kind: p.kind,
        fields: p.fields,
        heading: p.heading,
        intro: p.intro,
        buttonLabel: p.buttonLabel,
        consentText: p.consentText,
        privacyUrl: p.privacyUrl,
        successMessage: form.row.content.successMessage,
        style: p.style,
        popup: form.row.popup,
        organisationName: p.organisationName,
        token: signFormToken(secret, p.publicId),
      };
    },
  );

  app.post(
    '/api/f/:publicId',
    { ...quietRoute, bodyLimit: SUBMIT_BODY_LIMIT, config: { rateLimit: submitLimit } },
    async (request): Promise<PublicSubmitResult> => {
      const { publicId } = parsePublicId(request.params);
      const body = asRecord(request.body);
      const form = await load(publicId);
      if (!form) throw unavailable();
      if ((await screen(request, form, body)) === 'honeypot') return fakeSuccess(form);
      return submitForm(
        { db: app.db, jobs: app.jobs },
        { organisationId: form.organisationId, formId: form.row.id, body, ipAddress: request.ip },
      );
    },
  );

  // ---- Hosted pages ---------------------------------------------------------

  const html = (reply: FastifyReply, csp: string, body: string, status = 200) =>
    reply
      .code(status)
      .header('content-type', 'text/html; charset=utf-8')
      .header('content-security-policy', csp)
      .header('cache-control', 'no-store')
      .removeHeader('x-frame-options')
      .send(body);

  const formCsp = (form: LoadedForm) =>
    pageCsp({
      allowedDomains: form.row.allowed_domains,
      redirectUrl:
        form.row.content.afterSubmit === 'redirect' ? form.row.content.redirectUrl : null,
    });

  const unavailablePage = (reply: FastifyReply) =>
    html(
      reply,
      pageCsp(),
      renderMessagePage({
        title: 'Form not available',
        text: 'This form is not available any more.',
        status: 'alert',
      }),
      404,
    );

  app.get(
    '/f/:publicId',
    { ...quietRoute, config: { rateLimit: viewLimit } },
    async (request, reply) => {
      const parsed = publicIdParams.safeParse(request.params);
      const form = parsed.success ? await load(parsed.data.publicId) : null;
      if (!form) return unavailablePage(reply);
      await countView(form);
      return html(
        reply,
        formCsp(form),
        renderFormPage(form.page, { token: signFormToken(secret, form.page.publicId) }),
      );
    },
  );

  app.post(
    '/f/:publicId',
    { ...quietRoute, bodyLimit: SUBMIT_BODY_LIMIT, config: { rateLimit: submitLimit } },
    async (request, reply) => {
      const parsed = publicIdParams.safeParse(request.params);
      const form = parsed.success ? await load(parsed.data.publicId) : null;
      if (!form) return unavailablePage(reply);
      const body = asRecord(request.body);
      const values: Record<string, string | string[]> = {};
      for (const f of form.page.fields) {
        const v = body[f.name];
        if (typeof v === 'string') values[f.name] = v.slice(0, 500);
        else if (Array.isArray(v)) values[f.name] = v.filter((x) => typeof x === 'string');
      }
      const again = (
        status: number,
        state: { errors?: Record<string, string[]>; alert?: string },
      ) =>
        html(
          reply,
          formCsp(form),
          renderFormPage(form.page, {
            token: signFormToken(secret, form.page.publicId),
            values,
            ...state,
          }),
          status,
        );
      let result: PublicSubmitResult;
      try {
        result =
          (await screen(request, form, body)) === 'honeypot'
            ? fakeSuccess(form)
            : await submitForm(
                { db: app.db, jobs: app.jobs },
                {
                  organisationId: form.organisationId,
                  formId: form.row.id,
                  body,
                  ipAddress: request.ip,
                },
              );
      } catch (err) {
        if (!(err instanceof AppError)) throw err;
        if (err.code === 'VALIDATION_FAILED') {
          return again(400, { errors: err.fieldErrors, alert: 'Check the highlighted fields.' });
        }
        if (err.code === 'FORM_UNAVAILABLE') return unavailablePage(reply);
        return again(err.statusCode, {
          alert:
            err.code === 'FORM_RETRY'
              ? 'Something went wrong. Please check your details and send the form again.'
              : err.message,
        });
      }
      if (result.redirectUrl) return reply.redirect(result.redirectUrl, 303);
      if (form.row.content.afterSubmit === 'page') {
        return reply.redirect(
          `/f/${form.page.publicId}/thanks${result.confirmationRequired ? '?confirm=1' : ''}`,
          303,
        );
      }
      return html(
        reply,
        formCsp(form),
        renderFormPage(form.page, { token: '', message: result.message }),
      );
    },
  );

  app.get(
    '/f/:publicId/thanks',
    { ...quietRoute, config: { rateLimit: viewLimit } },
    async (request, reply) => {
      const parsed = publicIdParams.safeParse(request.params);
      const form = parsed.success ? await load(parsed.data.publicId) : null;
      if (!form) return unavailablePage(reply);
      const confirm = (request.query as { confirm?: unknown }).confirm === '1';
      return html(
        reply,
        formCsp(form),
        renderMessagePage({
          title: 'Thank you',
          text: confirm
            ? `${form.row.content.successMessage}\n\n${CONFIRMATION_REQUIRED_MESSAGE}`
            : form.row.content.successMessage,
          organisationName: form.page.organisationName,
          style: form.row.style,
        }),
      );
    },
  );

  // ---- Double opt-in confirmation --------------------------------------------

  async function findConfirmation(token: string) {
    const [found] = (
      await app.db.execute<{ organisation_id: string; confirmation_id: string }>(
        sql`select organisation_id, confirmation_id from app_form_confirmation_by_token(${hashToken(token)})`,
      )
    ).rows;
    return found ?? null;
  }

  const invalidConfirmation = (reply: FastifyReply) =>
    html(
      reply,
      pageCsp(),
      renderMessagePage({
        title: 'Link not valid',
        text: 'This confirmation link is not valid. Use the link in the most recent email you received, or sign up again.',
        status: 'alert',
      }),
      400,
    );

  app.get(
    '/f/confirm/:token',
    { ...quietRoute, config: { rateLimit: confirmLimit } },
    async (request, reply) => {
      const parsed = tokenParams.safeParse(request.params);
      const found = parsed.success ? await findConfirmation(parsed.data.token) : null;
      if (!found) return invalidConfirmation(reply);
      const state = await withTenant(
        app.db,
        { organisationId: found.organisation_id, userId: null },
        async (tx) =>
          (
            await tx.execute<{
              confirmed: boolean;
              expired: boolean;
              organisation_name: string;
            }>(sql`
              select fc.confirmed_at is not null as confirmed, fc.expires_at <= now() as expired,
                     o.name as organisation_name
              from form_confirmations fc join organisations o on o.id = fc.organisation_id
              where fc.organisation_id = ${found.organisation_id} and fc.id = ${found.confirmation_id}`)
          ).rows[0],
      );
      if (!state) return invalidConfirmation(reply);
      const org = state.organisation_name;
      if (state.confirmed) {
        return html(
          reply,
          pageCsp(),
          renderMessagePage({
            title: 'Already confirmed',
            text: `Your subscription to ${org} is confirmed.`,
            organisationName: org,
          }),
        );
      }
      if (state.expired) return expiredPage(reply, org);
      return html(
        reply,
        pageCsp(),
        renderMessagePage({
          title: 'Confirm your subscription',
          text: `Confirm that you want to receive emails from ${org}.`,
          organisationName: org,
          button: 'Confirm subscription',
        }),
      );
    },
  );

  const expiredPage = (reply: FastifyReply, org: string) =>
    html(
      reply,
      pageCsp(),
      renderMessagePage({
        title: 'Link expired',
        text: `This confirmation link has expired. Sign up again on ${org}'s form to get a new one.`,
        organisationName: org,
        status: 'alert',
      }),
      410,
    );

  app.post(
    '/f/confirm/:token',
    { ...quietRoute, bodyLimit: 1024, config: { rateLimit: confirmLimit } },
    async (request, reply) => {
      const parsed = tokenParams.safeParse(request.params);
      const found = parsed.success ? await findConfirmation(parsed.data.token) : null;
      if (!found) return invalidConfirmation(reply);
      const { outcome, organisationName } = await confirmSubscription(app.db, {
        organisationId: found.organisation_id,
        confirmationId: found.confirmation_id,
        ipAddress: request.ip,
      });
      if (outcome === 'invalid') return invalidConfirmation(reply);
      if (outcome === 'expired') return expiredPage(reply, organisationName);
      return html(
        reply,
        pageCsp(),
        renderMessagePage({
          title: 'Subscription confirmed',
          text: `Thank you. You will now receive emails from ${organisationName}. You can unsubscribe at any time using the link in every email.`,
          organisationName,
        }),
      );
    },
  );
}

function parsePublicId(params: unknown): { publicId: string } {
  const parsed = publicIdParams.safeParse(params);
  if (!parsed.success) throw unavailable();
  return parsed.data;
}

function asRecord(body: unknown): Record<string, unknown> {
  return body && typeof body === 'object' && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
}
