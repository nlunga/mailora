/**
 * Route-wide security checks (slice 21d). Every route the app registers is
 * exercised, so a route added later without authentication, an Origin check
 * or a permission check fails here even if its own tests forget to look.
 *
 * - Without credentials, every route not named public answers 401.
 * - Without an Origin, every state-changing session route answers 403 (CSRF).
 * - An organisation owner who is not a platform administrator cannot use the
 *   super-admin portal.
 * - A read-only member gets 403 from every write route (valid bodies, so the
 *   permission check is what answers), and from the areas it may not read.
 * - Another organisation's owner, using the victim's real ids in paths and
 *   bodies, gets the same answer as for an id that does not exist, and the
 *   victim's data is unchanged afterwards.
 * - Hostile bodies, malformed JSON and hostile query strings never cause a
 *   server error.
 *
 * The modules' own tests check each permission and tenant rule in depth; this
 * file is the net under them.
 */
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { FORM_TEMPLATES, defaultBrandKit, starterDocument } from '@mailora/shared';
import {
  COOKIE,
  ORIGIN,
  STRONG_PASSWORD,
  createTestContext,
  resetDatabase,
  uniqueEmail,
  type TestContext,
} from './helpers.js';
import { memberWithRole, tenant, type Tenant } from './tenant-helpers.js';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const key = (r: { method: string; url: string }) => `${r.method} ${r.url}`;

/** Routes anyone may call, and why. Everything else needs a session or an API key. */
const PUBLIC = new Map<string, string>([
  ['GET /api/health', 'liveness check'],
  ['GET /api/health/ready', 'readiness check'],
  ['GET /api/health/worker', 'worker heartbeat check'],
  ['GET /api/platform/status', 'announcement and maintenance banner'],
  ['GET /api/plans', 'plans and prices on the home page'],
  ['POST /api/auth/register', 'creating an account'],
  ['POST /api/auth/login', 'signing in'],
  ['POST /api/auth/logout', 'signing out (a no-op without a session)'],
  ['POST /api/auth/verify-email', 'emailed one-time token'],
  ['POST /api/auth/password-reset/request', 'forgotten password'],
  ['POST /api/auth/password-reset/confirm', 'emailed one-time token'],
  ['POST /api/auth/email-change/confirm', 'emailed one-time token, opened from the new inbox'],
  ['POST /api/auth/email-change/undo', 'emailed one-time token, opened from the previous inbox'],
  ['POST /api/auth/mfa', 'the sign-in challenge cookie a right password set (slice 22b)'],
  ['POST /api/invitations/preview', 'emailed invitation token'],
  ['POST /api/invitations/accept-new', 'emailed invitation token'],
  ['GET /api/unsubscribe/:token', 'signed unsubscribe link'],
  ['POST /api/unsubscribe/:token', 'signed unsubscribe link (one-click)'],
  ['GET /api/t/ready', 'fixed reply for tracking-domain checks'],
  ['GET /api/t/o/:file', 'open-tracking pixel'],
  ['GET /api/t/c/:token/:idx', 'signed click-tracking link'],
  ['GET /api/f/embed.js', 'form embed script'],
  ['GET /i/:shard/:file', 'image files, shown in sent emails and hosted forms (ADR-0022)'],
  ['OPTIONS /api/f/:publicId', 'CORS preflight for embedded forms'],
  ['POST /api/f/:publicId/view', 'embedded form view count'],
  ['GET /api/f/:publicId', 'published form for embedding'],
  ['POST /api/f/:publicId', 'form submission'],
  ['GET /f/:publicId', 'hosted form page'],
  ['POST /f/:publicId', 'hosted form submission'],
  ['GET /f/:publicId/thanks', 'hosted thank-you page'],
  ['GET /f/confirm/:token', 'double opt-in link'],
  ['POST /f/confirm/:token', 'double opt-in confirmation'],
  ['GET /api/v1/openapi.json', 'public API description'],
  ['POST /api/webhooks/paystack', 'payment provider, HMAC-signed'],
  ['POST /api/webhooks/ses', 'email provider, SNS-signed'],
]);

/** Called without a browser session, so no Origin check (other authentication applies). */
const originExempt = (url: string) =>
  ['/api/v1/', '/api/webhooks/', '/f/', '/api/f/', '/api/unsubscribe/', '/api/t/'].some((p) =>
    url.startsWith(p),
  );

/** Write routes any member may use on their own account. */
const SELF_SERVICE = new Set([
  'POST /api/auth/logout',
  // One's own account settings (slice 22a), whatever the role.
  'PATCH /api/account/profile',
  'POST /api/account/password',
  'POST /api/account/email',
  'DELETE /api/account/email',
  // Two-factor sign-in (slice 22b), whatever the role.
  'POST /api/account/mfa/setup',
  'POST /api/account/mfa/enable',
  'POST /api/account/mfa/disable',
  'POST /api/account/mfa/recovery-codes',
  'POST /api/auth/verify-email/resend',
  'POST /api/organisations',
  'POST /api/organisations/switch',
  'POST /api/invitations/accept',
  'DELETE /api/admin/session',
  // One's own background export (slice B): each is its requester's alone.
  'DELETE /api/exports/:id',
]);
/** Reads that take a body, so POST. */
const READS_BY_POST = new Set([
  'POST /api/segments/preview',
  'POST /api/segments/:id/count',
  'POST /api/email/preview',
]);
/**
 * Reads a read-only member may not make: billing:read, audit:read,
 * integrations:read and contacts:export.
 */
const READ_ONLY_CANNOT_READ = [
  '/api/contacts/export.csv',
  '/api/campaigns/:id/activity.csv',
  '/api/billing',
  '/api/organisation/audit',
  '/api/integrations',
  '/api/automations/:id/webhook-secret',
];

/** The victim organisation's resources, for paths and bodies. */
interface Ids {
  invitation: string;
  member: string;
  audience: string;
  tag: string;
  field: string;
  contact: string;
  import: string;
  segment: string;
  design: string;
  version: string;
  section: string;
  image: string;
  brandKit: string;
  campaign: string;
  domain: string;
  automation: string;
  automationEmail: string;
  run: string;
  form: string;
  apiKey: string;
  webhook: string;
  delivery: string;
  invoice: string;
  dataExport: string;
  reference: string;
  userId: string;
  orgId: string;
}

const ID_BY_PREFIX: [string, keyof Ids][] = [
  ['/api/admin/organisations/', 'orgId'],
  ['/api/v1/contacts/', 'contact'],
  ['/api/v1/campaigns/', 'campaign'],
  ['/api/v1/transactional/', 'campaign'],
  ['/api/admin/users/', 'userId'],
  ['/api/organisation/invitations/', 'invitation'],
  ['/api/organisation/members/', 'member'],
  ['/api/audiences/', 'audience'],
  ['/api/tags/', 'tag'],
  ['/api/custom-fields/', 'field'],
  ['/api/contacts/', 'contact'],
  ['/api/imports/', 'import'],
  ['/api/segments/', 'segment'],
  ['/api/designs/', 'design'],
  ['/api/sections/', 'section'],
  ['/api/images/', 'image'],
  ['/api/brand-kits/', 'brandKit'],
  ['/api/campaigns/', 'campaign'],
  ['/api/sending-domains/', 'domain'],
  ['/api/automations/', 'automation'],
  ['/api/forms/', 'form'],
  ['/api/integrations/api-keys/', 'apiKey'],
  ['/api/integrations/webhooks/', 'webhook'],
  ['/api/billing/invoices/', 'invoice'],
  ['/api/exports/', 'dataExport'],
];
const PARAM_IDS: Record<string, keyof Ids> = {
  userId: 'member',
  audienceId: 'audience',
  versionId: 'version',
  campaignId: 'automationEmail',
  runId: 'run',
  deliveryId: 'delivery',
  reference: 'reference',
  domainId: 'domain',
  // Any number: test/transactional.test.ts checks another organisation's message.
  messageId: 'delivery',
};

/** A path with the victim's ids, or with ids that exist nowhere (`ids` null). */
function fill(url: string, ids: Ids | null): string {
  return url.replace(/:([a-zA-Z]+)/g, (_m, name: string) => {
    if (name === 'idx') return '0';
    if (name === 'file') return 'x.png';
    if (name === 'token' || name === 'publicId') return randomUUID();
    if (name === 'key') return url.includes('/plans/') ? 'starter' : 'signups_enabled';
    const numeric = name === 'runId' || name === 'deliveryId' || name === 'messageId';
    if (!ids) {
      if (numeric) return '987654321';
      return name === 'reference' ? `mlr-${'0'.repeat(24)}` : randomUUID();
    }
    if (name === 'id') {
      const found = ID_BY_PREFIX.find(([p]) => url.startsWith(p));
      if (!found) throw new Error(`No id for ${url}`);
      return ids[found[1]];
    }
    const field = PARAM_IDS[name];
    if (!field) throw new Error(`No value for :${name} in ${url}`);
    return ids[field];
  });
}

const segmentDefinition = (tag: string) => ({
  match: 'all',
  groups: [{ match: 'all', conditions: [{ kind: 'tag', op: 'has', tagId: tag }] }],
});
const formInput = (audienceId: string) => {
  const t = FORM_TEMPLATES.find((x) => x.key === 'newsletter')!;
  return { name: 'Sign-up', audienceId, tagIds: [], ...t.build() };
};

/** A valid body for each write route that checks its body, built from `ids`. */
function bodyFor(k: string, ids: Ids): unknown {
  const bodies: Record<string, () => unknown> = {
    'POST /api/v1/transactional/:id/send': () => ({ to: 'matrix@example.org' }),
    'POST /api/organisations': () => ({ name: 'Second Org' }),
    'PATCH /api/organisation': () => ({ organisationId: ids.orgId, name: 'Renamed Org' }),
    'PATCH /api/deliverability/settings': () => ({ softBounceLimit: 4 }),
    'PATCH /api/account/profile': () => ({ name: 'Renamed Person' }),
    'POST /api/account/password': () => ({
      currentPassword: STRONG_PASSWORD,
      newPassword: 'another-long-passphrase',
    }),
    'POST /api/account/email': () => ({
      email: uniqueEmail('moved'),
      currentPassword: STRONG_PASSWORD,
    }),
    'POST /api/account/mfa/setup': () => ({ currentPassword: STRONG_PASSWORD }),
    'POST /api/account/mfa/enable': () => ({ code: '000000' }),
    'POST /api/account/mfa/disable': () => ({ currentPassword: STRONG_PASSWORD, code: '000000' }),
    'POST /api/account/mfa/recovery-codes': () => ({ code: '000000' }),
    'POST /api/organisations/switch': () => ({ organisationId: ids.orgId }),
    'POST /api/organisation/invitations': () => ({ email: uniqueEmail('x'), role: 'analyst' }),
    'PATCH /api/organisation/members/:userId': () => ({ role: 'admin' }),
    'POST /api/invitations/accept': () => ({ token: 'x'.repeat(43) }),
    'POST /api/audiences': () => ({ name: 'Stolen' }),
    'POST /api/campaigns/:id/ab-winner': () => ({ version: 0 }),
    'POST /api/exports': () => ({ kind: 'contacts', filters: { audienceId: ids.audience } }),
    'PATCH /api/audiences/:id': () => ({ name: 'Renamed' }),
    'POST /api/tags': () => ({ name: 'Stolen' }),
    'PATCH /api/tags/:id': () => ({ name: 'Renamed' }),
    'POST /api/custom-fields': () => ({ label: 'Extra', key: 'extra', type: 'text' }),
    'PATCH /api/custom-fields/:id': () => ({ label: 'Renamed' }),
    'POST /api/contacts': () => ({
      email: uniqueEmail('new'),
      subscriptions: [{ audienceId: ids.audience, status: 'subscribed' }],
      consentAttested: true,
    }),
    'PATCH /api/contacts/:id': () => ({ firstName: 'Changed' }),
    'PUT /api/contacts/:id/subscriptions/:audienceId': () => ({ status: 'unsubscribed' }),
    'PUT /api/contacts/:id/tags': () => ({ tagIds: [ids.tag] }),
    'POST /api/contacts/bulk': () => ({
      action: 'add_tag',
      tagId: ids.tag,
      contactIds: [ids.contact],
    }),
    'POST /api/imports/:id/start': () => ({ columns: ['email'], updateExisting: true }),
    'POST /api/segments': () => ({ name: 'Stolen', definition: segmentDefinition(ids.tag) }),
    'PUT /api/segments/:id': () => ({ name: 'Renamed', definition: segmentDefinition(ids.tag) }),
    'POST /api/segments/preview': () => ({ definition: segmentDefinition(ids.tag) }),
    'POST /api/email/preview': () => ({ document: starterDocument(), subject: 'Hi' }),
    'POST /api/designs': () => ({ name: 'Stolen' }),
    'PUT /api/designs/:id': () => ({ revision: 1, document: starterDocument() }),
    'POST /api/designs/:id/test': () => ({ userIds: [ids.userId] }),
    'POST /api/designs/:id/versions': () => ({ label: 'Mine now' }),
    'POST /api/designs/:id/versions/:versionId/restore': () => ({ revision: 1 }),
    'POST /api/sections': () => ({
      name: 'Stolen',
      category: 'footer',
      row: starterDocument().rows[1],
    }),
    'PATCH /api/sections/:id': () => ({ name: 'Renamed' }),
    'PATCH /api/images/:id': () => ({ name: 'Renamed' }),
    'POST /api/images/import': () => ({ url: 'https://127.0.0.1/stolen.png' }),
    'POST /api/sections/:id/versions': () => ({ basedOn: 1, row: starterDocument().rows[1] }),
    'POST /api/brand-kits': () => ({ name: 'Stolen', kit: defaultBrandKit() }),
    'PATCH /api/brand-kits/:id': () => ({ name: 'Renamed' }),
    'POST /api/campaigns': () => ({ name: 'Stolen', source: { type: 'design', id: ids.design } }),
    'PATCH /api/campaigns/:id': () => ({
      name: 'Renamed',
      audienceId: ids.audience,
      segmentId: ids.segment,
    }),
    'POST /api/campaigns/:id/test': () => ({ userIds: [ids.userId] }),
    'POST /api/campaigns/:id/schedule': () => ({ sendAt: 'now', confirmRecipients: 1 }),
    'PUT /api/sending-domains/:id/tracking-host': () => ({ label: 'click' }),
    'POST /api/sending-domains': () => ({ domain: `stolen-${Date.now()}.example` }),
    'POST /api/automations': () => ({
      name: 'Stolen',
      audienceId: ids.audience,
      trigger: { type: 'subscribed' },
    }),
    'PATCH /api/automations/:id': () => ({ revision: 0, name: 'Renamed' }),
    'PATCH /api/automations/:id/emails/:campaignId': () => ({
      fromName: 'Thief',
      fromEmail: 'thief@thief.example',
      subject: 'Hello',
    }),
    'POST /api/forms': () => formInput(ids.audience),
    'PUT /api/forms/:id': () => ({ revision: 1, form: formInput(ids.audience) }),
    'POST /api/billing/fake/:reference': () => ({ outcome: 'success' }),
    'POST /api/integrations/api-keys': () => ({ name: 'Stolen', scopes: ['contacts:read'] }),
    'POST /api/integrations/webhooks': () => ({
      url: 'https://hooks.thief.example/in',
      events: ['contact.created'],
    }),
    'PUT /api/integrations/webhooks/:id': () => ({
      url: 'https://hooks.thief.example/in',
      events: ['contact.created'],
    }),
    'POST /api/billing/checkout': () => ({ planKey: 'starter' }),
    'POST /api/billing/change-plan': () => ({ planKey: 'starter' }),
    'POST /api/admin/session': () => ({ code: '123456' }),
  };
  return bodies[k]?.() ?? {};
}

let ctx: TestContext;
let victim: Tenant;
let readOnly: Awaited<ReturnType<typeof memberWithRole>>;
let attacker: Tenant;
let ids: Ids;
/** The attacker's own resources, valid for the attacker's own requests. */
let attackerIds: Ids;
let addressCounter = 0;
/** A fresh client address per request, so rate limits do not answer for the check. */
const nextAddress = () => {
  addressCounter += 1;
  return `10.20.${(addressCounter >> 8) & 255}.${addressCounter & 255}`;
};

function send(
  method: string,
  url: string,
  opts: {
    cookie?: string;
    bearer?: string;
    origin?: boolean;
    body?: unknown;
    raw?: string;
    type?: string;
  } = {},
) {
  const headers: Record<string, string> = {};
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  if (opts.origin !== false) headers.origin = ORIGIN;
  const hasBody = opts.raw !== undefined || opts.body !== undefined;
  if (hasBody) headers['content-type'] = opts.type ?? 'application/json';
  return ctx.app.inject({
    method: method as Method,
    url,
    headers,
    remoteAddress: nextAddress(),
    ...(opts.cookie ? { cookies: { [COOKIE]: opts.cookie } } : {}),
    ...(hasBody ? { payload: opts.raw ?? JSON.stringify(opts.body) } : {}),
  });
}

/** One request per route; `body` false sends none. */
function call(
  r: { method: string; url: string },
  who: string | undefined,
  pathIds: Ids | null,
  bodyIds: Ids,
): Promise<LightMyRequestResponse> {
  const url = fill(r.url, pathIds);
  if (r.method === 'POST' && r.url === '/api/imports') {
    return send('POST', `${url}?fileName=c.csv`, {
      cookie: who,
      raw: 'email\nnew@example.test\n',
      type: 'text/csv',
    });
  }
  const write = r.method !== 'GET' && r.method !== 'OPTIONS';
  return send(r.method, url, {
    cookie: who,
    ...(write ? { body: bodyFor(key(r), bodyIds) } : {}),
  });
}

async function created(t: Tenant, url: string, body: unknown): Promise<string> {
  const res = await t.api('POST', url, body);
  expect(res.statusCode, `${url}: ${res.body}`).toBeLessThan(300);
  return res.json<{ id: string }>().id;
}

/** Every kind of resource the routes act on, in one organisation. */
async function resources(t: Tenant, memberUserId: string, name: string): Promise<Ids> {
  const q = ctx.owner;
  const audience = await created(t, '/api/audiences', { name: 'Customers' });
  const tag = await created(t, '/api/tags', { name: 'VIP' });
  const field = await created(t, '/api/custom-fields', {
    label: 'Company',
    key: 'company',
    type: 'text',
  });
  const webhook = (
    await t.api('POST', '/api/integrations/webhooks', {
      url: `https://hooks.${name}.example/in`,
      events: ['contact.created'],
    })
  ).json<{ endpoint: { id: string } }>().endpoint.id;
  const contact = await created(t, '/api/contacts', {
    email: uniqueEmail('grace'),
    firstName: 'Grace',
    subscriptions: [{ audienceId: audience, status: 'subscribed' }],
    consentAttested: true,
  });
  const upload = await send('POST', '/api/imports?fileName=c.csv', {
    cookie: t.cookie,
    raw: 'email\nalan@example.test\n',
    type: 'text/csv',
  });
  expect(upload.statusCode, upload.body).toBe(201);
  const segment = await created(t, '/api/segments', {
    name: 'VIPs',
    definition: segmentDefinition(tag),
  });
  const design = await created(t, '/api/designs', { name: 'Newsletter' });
  await t.api('POST', `/api/designs/${design}/versions`, { label: 'Approved' });
  const section = await created(t, '/api/sections', {
    name: 'Footer',
    category: 'footer',
    row: starterDocument().rows[1],
  });
  const brandKit = await created(t, '/api/brand-kits', { name: 'Main', kit: defaultBrandKit() });
  const campaign = await created(t, '/api/campaigns', {
    name: 'Spring',
    source: { type: 'design', id: design },
  });
  const domain = await created(t, '/api/sending-domains', { domain: `${name}.example` });
  const automation = await created(t, '/api/automations', {
    name: 'Welcome',
    audienceId: audience,
    trigger: { type: 'subscribed' },
  });
  const email = await t.api('POST', `/api/automations/${automation}/emails`, {});
  expect(email.statusCode, email.body).toBeLessThan(300);
  const form = await created(t, '/api/forms', formInput(audience));
  const asked = await t.api('POST', '/api/exports', { kind: 'contacts' });
  expect(asked.statusCode, asked.body).toBe(202);
  const dataExport = asked.json<{ id: string }>().id;
  const apiKey = (
    await t.api('POST', '/api/integrations/api-keys', { name: 'Shop', scopes: ['contacts:read'] })
  ).json<{ id: string }>().id;
  const invitation = await created(t, '/api/organisation/invitations', {
    email: uniqueEmail('invitee'),
    role: 'analyst',
  });
  const checkout = await t.api('POST', '/api/billing/checkout', { planKey: 'starter' });
  const reference = checkout.json<{ reference: string }>().reference;
  expect(reference).toMatch(/^mlr-/);

  const one = async (sql: string, params: unknown[]) =>
    String((await q.query<{ id: string }>(sql, params)).rows[0]!.id);
  return {
    invitation,
    member: memberUserId,
    audience,
    tag,
    field,
    contact,
    import: upload.json<{ id: string }>().id,
    segment,
    design,
    version: await one(
      'select id from email_design_versions where design_id = $1 order by id limit 1',
      [design],
    ),
    section,
    image: await one(
      `insert into images (organisation_id, storage_key, name, content_type, width, height, bytes, sha256, source)
       values ($1, $2, 'Logo', 'image/png', 10, 10, 100, $3, 'upload') returning id`,
      [
        t.orgId,
        `${name.slice(0, 2).toLowerCase().padEnd(2, 'x')}/${name.padEnd(32, 'A').slice(0, 32)}.png`,
        name,
      ],
    ),
    brandKit,
    campaign,
    domain,
    automation,
    automationEmail: await one(
      'select id from campaigns where automation_id = $1 order by created_at limit 1',
      [automation],
    ),
    run: await one(
      `insert into automation_runs (organisation_id, automation_id, contact_id, status, finished_at)
       values ($1, $2, $3, 'failed', now()) returning id`,
      [t.orgId, automation, contact],
    ),
    form,
    apiKey,
    webhook,
    delivery: await one(
      'select id from webhook_deliveries where endpoint_id = $1 order by id limit 1',
      [webhook],
    ),
    invoice: await one(
      `insert into billing_invoices (organisation_id, number, plan_key, plan_name, total_minor, status, seller, buyer)
       values ($1, $2, 'starter', 'Starter', 100, 'paid', '{}', '{}') returning id`,
      [t.orgId, `INV-TEST-${name}`],
    ),
    dataExport,
    reference,
    userId: t.userId,
    orgId: t.orgId,
  };
}

/** What the victim can see: every read of its own data, for before/after comparison. */
async function snapshot(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const r of ctx.app.routeList) {
    if (r.method !== 'GET' || PUBLIC.has(key(r))) continue;
    if (/^\/api\/(auth|admin|health|platform|v1|billing\/fake)/.test(r.url)) continue;
    if (r.url === '/api/organisation/audit') {
      // The victim's own CSV-export reads in this loop are recorded; any other row is a change.
      const res = await send('GET', '/api/organisation/audit?limit=100', { cookie: victim.cookie });
      const own = new Set(['contacts.exported', 'campaign.activity_exported']);
      const items = res
        .json<{ items: { action: string; actor: { userId: string } | null }[] }>()
        .items.filter((i) => !(own.has(i.action) && i.actor?.userId === victim.userId));
      out[key(r)] = `${res.statusCode} ${JSON.stringify(items)}`;
      continue;
    }
    const res = await send('GET', fill(r.url, ids), { cookie: victim.cookie });
    out[key(r)] = `${res.statusCode} ${res.body}`;
  }
  return out;
}

const sessionRoutes = () =>
  ctx.app.routeList.filter(
    (r) => !PUBLIC.has(key(r)) && !r.url.startsWith('/api/v1/') && !r.url.startsWith('/api/admin'),
  );

beforeAll(async () => {
  ctx = await createTestContext();
  await resetDatabase(ctx.owner);
  await ctx.app.ready();
  readOnly = await memberWithRole(ctx, 'read_only');
  victim = readOnly.owner;
  const members = (await victim.api('GET', '/api/organisation/members')).json<{
    members: { userId: string; role: string }[];
  }>().members;
  const member = members.find((m) => m.role === 'read_only')!;
  ids = await resources(victim, member.userId, 'victim');
  attacker = await tenant(ctx, 'Mallory');
  // Verified, so routes that need a verified address reach their lookup.
  await ctx.owner.query('update users set email_verified_at = now() where id = $1', [
    attacker.userId,
  ]);
  attackerIds = await resources(attacker, attacker.userId, 'mallory');
}, 120_000);
afterAll(async () => ctx?.close());

describe('route-wide security checks', { timeout: 180_000 }, () => {
  it('covers every route, and every public route still exists', () => {
    const all = new Set(ctx.app.routeList.map(key));
    expect(ctx.app.routeList.length).toBeGreaterThan(200);
    expect([...PUBLIC.keys()].filter((k) => !all.has(k))).toEqual([]);
    expect([...SELF_SERVICE, ...READS_BY_POST].filter((k) => !all.has(k))).toEqual([]);
  });

  it('refuses every non-public route without credentials (401)', async () => {
    const wrong: string[] = [];
    for (const r of ctx.app.routeList) {
      if (PUBLIC.has(key(r))) continue;
      const res = await call(r, undefined, null, ids);
      if (res.statusCode !== 401) wrong.push(`${key(r)} -> ${res.statusCode}`);
      // An invalid body too: the session is checked before the input (AUD-371).
      if (r.method !== 'GET' && r.method !== 'OPTIONS') {
        const empty = await send(r.method, fill(r.url, null), { body: {} });
        if (empty.statusCode !== 401) wrong.push(`${key(r)} (empty body) -> ${empty.statusCode}`);
      }
    }
    expect(wrong.join('\n')).toBe('');
  });

  it('refuses every state-changing browser route without an Origin (403, CSRF)', async () => {
    const wrong: string[] = [];
    for (const r of ctx.app.routeList) {
      if (r.method === 'GET' || r.method === 'OPTIONS' || originExempt(r.url)) continue;
      if (r.method === 'POST' && r.url === '/api/auth/logout') continue; // checked below
      const res = await send(r.method, fill(r.url, ids), {
        cookie: victim.cookie,
        origin: false,
        body: bodyFor(key(r), ids),
      });
      const code = res.statusCode === 403 ? res.json<{ error: { code: string } }>().error.code : '';
      if (code !== 'ORIGIN_REJECTED') wrong.push(`${key(r)} -> ${res.statusCode} ${code}`);
    }
    expect(wrong.join('\n')).toBe('');
    const logout = await send('POST', '/api/auth/logout', { cookie: victim.cookie, origin: false });
    expect(logout.json<{ error: { code: string } }>().error.code).toBe('ORIGIN_REJECTED');
  });

  it('keeps organisation owners out of the super-admin portal', async () => {
    const wrong: string[] = [];
    for (const r of ctx.app.routeList) {
      if (!r.url.startsWith('/api/admin') || r.url === '/api/admin/session') continue;
      const res = await call(r, victim.cookie, ids, ids);
      if (res.statusCode !== 401 && res.statusCode !== 403) {
        wrong.push(`${key(r)} -> ${res.statusCode}`);
      }
    }
    expect(wrong.join('\n')).toBe('');
    // Not a platform administrator: no code opens an admin session.
    const start = await send('POST', '/api/admin/session', {
      cookie: victim.cookie,
      body: { code: '123456' },
    });
    expect([401, 403]).toContain(start.statusCode);
  });

  it('refuses every write, and the areas it may not read, to a read-only member (403)', async () => {
    const wrong: string[] = [];
    for (const r of sessionRoutes()) {
      const k = key(r);
      if (SELF_SERVICE.has(k) || READS_BY_POST.has(k)) continue;
      const write = r.method !== 'GET' && r.method !== 'OPTIONS';
      const restricted = READ_ONLY_CANNOT_READ.some((p) => r.url.startsWith(p));
      if (!write && !restricted) continue;
      // The owner as the member acted on: removing oneself (leaving) is allowed.
      const res = await call(r, readOnly.cookie, { ...ids, member: victim.userId }, ids);
      // The permission check itself, not some other refusal.
      const code = res.statusCode === 403 ? res.json<{ error: { code: string } }>().error.code : '';
      if (code !== 'FORBIDDEN') wrong.push(`${k} -> ${res.statusCode} ${code}`);
    }
    expect(wrong.join('\n')).toBe('');
  });

  it("gives another organisation's owner nothing for the victim's ids, and changes nothing", async () => {
    const nowhere = Object.fromEntries(
      Object.entries(ids).map(([k, v]) => [k, /^\d+$/.test(v) ? '987654321' : randomUUID()]),
    ) as unknown as Ids;
    const before = await snapshot();
    const leaks: string[] = [];
    const bodyChecked: string[] = [];
    const answers: string[] = [];
    const hasId = (body: unknown) => /[0-9a-f]{8}-[0-9a-f]{4}-/.test(JSON.stringify(body));
    for (const r of sessionRoutes()) {
      if (r.url === '/api/auth/logout') continue;
      const k = key(r);
      const viaPath = r.url.includes(':');
      // 1. The victim's ids in the path (the body is valid for the attacker): answered 404,
      // as for ids that exist nowhere, or with a success that says nothing more.
      if (viaPath) {
        const real = await call(r, attacker.cookie, ids, attackerIds);
        const none = await call(r, attacker.cookie, null, attackerIds);
        const sameEmptySuccess =
          real.statusCode < 300 && real.statusCode === none.statusCode && real.body === none.body;
        answers.push(`path ${k} ${real.statusCode}`);
        if (real.statusCode !== 404 && !sameEmptySuccess) {
          leaks.push(
            `${k}: ${real.statusCode} ${real.body.slice(0, 100)} (none: ${none.statusCode})`,
          );
        }
      }
      // 2. The victim's ids in the body of the attacker's own request (its own campaign,
      // form or contact pointing at the victim's audience, segment, tag, design or user):
      // refused exactly as ids that exist nowhere.
      if (r.method !== 'GET' && r.method !== 'OPTIONS' && hasId(bodyFor(k, ids))) {
        const path = viaPath ? attackerIds : null;
        const real = await call(r, attacker.cookie, path, ids);
        const none = await call(r, attacker.cookie, path, nowhere);
        bodyChecked.push(k);
        answers.push(`body ${k} ${real.statusCode} ${real.body.slice(0, 90)}`);
        if (
          real.statusCode < 300 ||
          real.statusCode !== none.statusCode ||
          real.body !== none.body
        ) {
          leaks.push(
            `${k} (body): ${real.statusCode} ${real.body.slice(0, 100)} / ${none.statusCode}`,
          );
        }
      }
    }
    // MATRIX_DEBUG=<file> writes every answer, to see what the check actually met.
    if (process.env.MATRIX_DEBUG) writeFileSync(process.env.MATRIX_DEBUG, answers.join('\n'));
    expect(leaks.join('\n')).toBe('');
    // The body checks cover the attacker's own resources pointing at the victim's.
    expect(bodyChecked).toEqual(
      expect.arrayContaining([
        'POST /api/contacts',
        'PUT /api/contacts/:id/tags',
        'POST /api/contacts/bulk',
        'POST /api/campaigns',
        'PATCH /api/campaigns/:id',
        'POST /api/campaigns/:id/test',
        'POST /api/designs/:id/test',
        'PUT /api/segments/:id',
        'POST /api/automations',
        'POST /api/forms',
        'PUT /api/forms/:id',
        'POST /api/organisations/switch',
      ]),
    );
    expect(await snapshot()).toEqual(before);
  });

  it('never fails on hostile bodies, malformed JSON or hostile query strings', async () => {
    const hostile: unknown[] = [
      [],
      'x',
      null,
      JSON.parse('{"__proto__":{"admin":true},"constructor":{"prototype":{"admin":true}}}'),
      { name: 'y'.repeat(100_000), email: `${'a'.repeat(300)}@x.test`, id: "1' or '1'='1" },
      { a: { b: { c: { d: { e: { f: { g: { h: { i: { j: {} } } } } } } } } } },
      { name: 1, ids: 'x', status: {}, limit: -1, page: 1e308, tagIds: [null] },
    ];
    const errors: string[] = [];
    // The attacker's own organisation, with its real ids, so bodies reach the handlers
    // rather than a 404; the public API with a key holding every scope. Deletions last.
    const key_ = await attacker.api('POST', '/api/integrations/api-keys', {
      name: 'Fuzz',
      scopes: ['contacts:read', 'contacts:write', 'campaigns:read', 'events:write'],
    });
    expect(key_.statusCode, key_.body).toBe(201);
    const bearer = key_.json<{ key: string }>().key;
    const routes = [...ctx.app.routeList].sort(
      (a, b) => Number(a.method === 'DELETE') - Number(b.method === 'DELETE'),
    );
    for (const r of routes) {
      // Logout would end the session; the worker check answers 503 with no worker running;
      // the admin portal needs a platform administrator (checked above).
      if (r.url === '/api/auth/logout' || r.url === '/api/health/worker') continue;
      if (r.url.startsWith('/api/admin')) continue;
      const v1 = r.url.startsWith('/api/v1/');
      const url = fill(r.url, v1 ? attackerIds : PUBLIC.has(key(r)) ? null : attackerIds);
      const auth = PUBLIC.has(key(r))
        ? {}
        : v1
          ? { bearer, origin: false }
          : { cookie: attacker.cookie };
      if (r.method === 'GET') {
        const q = `?limit=-5&page=abc&cursor=%00%27&q=${'z'.repeat(5000)}&status[]=x&sort=;drop`;
        const res = await send('GET', url + q, auth);
        if (res.statusCode >= 500) errors.push(`${key(r)} query -> ${res.statusCode}`);
        continue;
      }
      if (r.method === 'OPTIONS') continue;
      for (const body of hostile) {
        const res = await send(r.method, url, { ...auth, body });
        if (res.statusCode >= 500)
          errors.push(`${key(r)} ${JSON.stringify(body).slice(0, 40)} -> ${res.statusCode}`);
      }
      const broken = await send(r.method, url, { ...auth, raw: '{"broken": ' });
      if (broken.statusCode >= 500) errors.push(`${key(r)} malformed -> ${broken.statusCode}`);
    }
    expect(errors.join('\n')).toBe('');
    // `__proto__` and `constructor.prototype` bodies polluted nothing.
    expect((Object.prototype as Record<string, unknown>).admin).toBeUndefined();
    expect(({} as Record<string, unknown>).admin).toBeUndefined();
  }, 300_000);
});
