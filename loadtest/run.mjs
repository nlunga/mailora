#!/usr/bin/env node
// Load and resource test driver (slice 21b). Drives the running production
// stack through its public HTTP API, like a browser or an integration would.
// No dependencies: Node 22's fetch. See loadtest/README.md.
//
//   node loadtest/run.mjs setup
//   node loadtest/run.mjs fix-plan        (re-apply the plan and domain)
//   node loadtest/run.mjs import 100000 [email prefix]
//   node loadtest/run.mjs queries
//   node loadtest/run.mjs campaign
//   node loadtest/run.mjs users <virtual users> <seconds> [think-ms]
//
// Environment: LOADTEST_BASE (default https://localhost:8443), LOADTEST_ORIGIN
// (the Origin header for writes; default LOADTEST_BASE), LOADTEST_PG_CONTAINER
// (default mailora-postgres-1), LOADTEST_WORKER_CONTAINER (default
// mailora-worker-1), LOADTEST_STATE (default loadtest/results/state.json),
// NODE_EXTRA_CA_CERTS for the local CA.
//
// FOR A WORKSTATION ONLY. `setup` gives the test organisation an unlimited
// plan and marks its sending domain verified directly in the database (as the
// PostgreSQL superuser), and `campaign` sends to every test contact. The
// driver refuses an address other than this machine or the stack's own `api`
// unless LOADTEST_ALLOW_REMOTE=1, and `campaign` refuses unless the worker
// delivers to Mailpit.
import { execFileSync } from 'node:child_process';
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const BASE = process.env.LOADTEST_BASE ?? 'https://localhost:8443';
const ORIGIN = process.env.LOADTEST_ORIGIN ?? BASE;
const STATE = process.env.LOADTEST_STATE ?? join(here, 'results', 'state.json');
const PG_CONTAINER = process.env.LOADTEST_PG_CONTAINER ?? 'mailora-postgres-1';
const WORKER_CONTAINER = process.env.LOADTEST_WORKER_CONTAINER ?? 'mailora-worker-1';

// Safety: only this machine, or the stack's API from inside its network.
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', 'api']);
if (!LOCAL_HOSTS.has(new URL(BASE).hostname) && process.env.LOADTEST_ALLOW_REMOTE !== '1') {
  console.error(
    `refusing ${BASE}: the load tests change plans and send email. Set LOADTEST_ALLOW_REMOTE=1 only for a copy with no customers and no real email provider.`,
  );
  process.exit(2);
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DOMAIN_RE = /^[a-z0-9.-]+$/;
// Values put into SQL come from the API or this script; check them anyway.
function uuid(v, what) {
  if (!UUID.test(String(v ?? ''))) throw new Error(`${what} is not a UUID: ${v}`);
  return v;
}
function domainName(v) {
  if (!DOMAIN_RE.test(String(v ?? ''))) throw new Error(`bad domain: ${v}`);
  return v;
}
function positive(v, what) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${what} must be a positive number, got ${v}`);
  return n;
}
const maxOf = (values) => values.reduce((m, v) => (v > m ? v : m), -Infinity);

mkdirSync(dirname(STATE), { recursive: true });
const state = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : {};
const save = () => writeFileSync(STATE, JSON.stringify(state, null, 2));

// --- HTTP -------------------------------------------------------------------
async function api(
  method,
  path,
  { body, raw, headers = {}, cookie = state.cookie, allow = [] } = {},
) {
  const init = {
    method,
    headers: { ...headers, ...(cookie ? { cookie } : {}) },
    redirect: 'manual',
  };
  if (method !== 'GET' && method !== 'HEAD') init.headers.origin = ORIGIN;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  if (raw) {
    init.body = raw;
    init.duplex = 'half';
  }
  const res = await fetch(BASE + path, init);
  if (!res.ok && !allow.includes(res.status)) {
    const text = await res.text();
    throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 1500)}`);
  }
  return res;
}
const json = async (...a) => (await api(...a)).json();

function psql(sql) {
  return execFileSync(
    'docker',
    [
      'exec',
      '-i',
      PG_CONTAINER,
      'psql',
      '-U',
      'postgres',
      '-d',
      'mailora',
      '-v',
      'ON_ERROR_STOP=1',
      '-At',
      '-c',
      sql,
    ],
    {
      encoding: 'utf8',
    },
  ).trim();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => performance.now();
const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;
function pct(values, p) {
  if (!values.length) return NaN;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}
async function timed(label, fn, runs = 5) {
  const times = [];
  let last;
  for (let i = 0; i < runs; i++) {
    const t = now();
    last = await fn();
    times.push(now() - t);
  }
  // Fewer than five runs make a median meaningless: show each run instead.
  const summary =
    runs >= 5
      ? `p50 ${pct(times, 50).toFixed(0).padStart(5)} ms   max ${maxOf(times).toFixed(0).padStart(5)} ms`
      : `runs ${times.map((t) => t.toFixed(0)).join(', ')} ms`;
  console.log(`${label.padEnd(58)} ${summary}`);
  return last;
}

// --- setup ------------------------------------------------------------------
// A new organisation has no subscription row (the free plan is implied).
function enterprisePlanAndDomain() {
  const o = uuid(state.organisationId, 'organisation id');
  const DOMAIN = domainName(state.domain);
  psql(`insert into organisation_subscriptions (organisation_id, plan_key, status, provider, created_at, updated_at)
        values ('${o}', 'enterprise', 'active', 'manual', now(), now())
        on conflict (organisation_id) do update set plan_key = 'enterprise', status = 'active', provider = 'manual'`);
  psql(`update sending_domains set dkim_status = 'verified', provider_status = 'not_applicable', verified_at = now(), last_checked_at = now(), check_requested_at = null
         where organisation_id = '${o}' and domain = '${DOMAIN}'`);
}
async function setup() {
  const email = `loadtest-${Date.now()}@example.com`;
  const password = `Load-${Math.random().toString(36).slice(2)}-test`;
  const res = await api('POST', '/api/auth/register', {
    body: { name: 'Load Test', email, password, organisationName: 'Load Test Org' },
    cookie: null,
  });
  state.cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  state.email = email;
  state.domain = `lt${Date.now()}.example.com`;
  state.password = password;
  const me = await json('GET', '/api/auth/me');
  state.organisationId = me.activeOrganisation?.id ?? me.organisations?.[0]?.id;
  uuid(state.organisationId, 'organisation id from /api/auth/me');

  // Unlimited plan, and a sending domain marked verified (no public DNS here).
  enterprisePlanAndDomain();
  await json('POST', '/api/sending-domains', { body: { domain: state.domain } });
  // The worker checks a new domain's DNS straight away (and finds nothing
  // here); mark it verified only after that first check has run.
  let checked = false;
  for (let i = 0; i < 30 && !checked; i++) {
    checked =
      psql(
        `select count(*) from sending_domains where organisation_id = '${state.organisationId}' and last_checked_at is not null`,
      ) === '1';
    if (!checked) await sleep(1000);
  }
  if (!checked)
    throw new Error('the worker did not check the new domain within 30 s; is it running?');
  enterprisePlanAndDomain();

  const audience = await json('POST', '/api/audiences', {
    body: { name: 'Load test list', doubleOptIn: false },
  });
  state.audienceId = uuid(audience.id ?? audience.audience?.id, 'audience id');
  save();
  console.log(
    `setup: ${email}, organisation ${state.organisationId}, audience ${state.audienceId}`,
  );
}

// --- import -----------------------------------------------------------------
async function importContacts(n, prefix = 'person') {
  const file = join(dirname(STATE), `contacts-${prefix}-${n}.csv`);
  if (!existsSync(file)) {
    const lines = ['email,first_name,last_name'];
    const first = [
      'Ada',
      'Grace',
      'Alan',
      'Thandi',
      'Sipho',
      'Lerato',
      'Johan',
      'Ayesha',
      'Pieter',
      'Naledi',
    ];
    const last = [
      'Lovelace',
      'Hopper',
      'Turing',
      'Nkosi',
      'Dlamini',
      'Mokoena',
      'Botha',
      'Patel',
      'Smit',
      'Khumalo',
    ];
    for (let i = 0; i < n; i++)
      lines.push(`${prefix}${i}@loadtest.example.net,${first[i % 10]},${last[(i * 7) % 10]}`);
    writeFileSync(file, lines.join('\n') + '\n');
  }
  const size = statSync(file).size;
  const t0 = now();
  const upload = await json('POST', `/api/imports?fileName=contacts-${n}.csv`, {
    raw: createReadStream(file),
    headers: { 'content-type': 'text/csv', 'content-length': String(size) },
  });
  const id = upload.id ?? upload.import?.id;
  const t1 = now();
  console.log(`import: upload of ${n} rows (${(size / 1048576).toFixed(1)} MB) ${secs(t1 - t0)}`);
  await json('POST', `/api/imports/${id}/start`, {
    body: {
      columns: ['email', 'firstName', 'lastName'],
      audienceId: state.audienceId,
      status: 'subscribed',
      consentAttested: true,
    },
  });
  let row;
  for (;;) {
    await sleep(1000);
    const r = await json('GET', `/api/imports/${id}`);
    row = r.import ?? r;
    if (['completed', 'failed', 'cancelled'].includes(row.status)) break;
  }
  const t2 = now();
  console.log(
    `import: processing ${secs(t2 - t1)} (${Math.round(n / ((t2 - t1) / 1000))} rows/s), status ${row.status}`,
  );
  console.log(`import: ${JSON.stringify(row.counts ?? row.summary ?? {})}`);
}

// --- queries ----------------------------------------------------------------
async function queries() {
  const total = psql(
    `select count(*) from contacts where organisation_id = '${state.organisationId}'`,
  );
  console.log(`queries: organisation has ${total} contacts`);
  await timed('contacts: first page (50)', () => json('GET', '/api/contacts?limit=50'));
  await timed(
    'contacts: 20 pages deep by cursor',
    async () => {
      let cursor;
      for (let i = 0; i < 20; i++) {
        const page = await json(
          'GET',
          `/api/contacts?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        );
        cursor = page.nextCursor;
        if (!cursor) break;
      }
    },
    3,
  );
  await timed('contacts: search exact address', () =>
    json('GET', '/api/contacts?limit=50&search=person77777%40loadtest.example.net'),
  );
  await timed('contacts: search prefix "person1234"', () =>
    json('GET', '/api/contacts?limit=50&search=person1234'),
  );
  await timed('contacts: search name "Khumalo"', () =>
    json('GET', '/api/contacts?limit=50&search=Khumalo'),
  );
  await timed('contacts: filtered by audience', () =>
    json('GET', `/api/contacts?limit=50&audienceId=${state.audienceId}`),
  );
  await timed('contacts: state subscribed', () =>
    json('GET', '/api/contacts?limit=50&state=subscribed'),
  );
  await timed('audiences list (with counts)', () => json('GET', '/api/audiences'));
  const def = (cond) => ({
    definition: { match: 'all', groups: [{ match: 'all', conditions: [cond] }] },
  });
  await timed(
    'segment preview: email contains "77"',
    () =>
      json('POST', '/api/segments/preview', {
        body: def({ kind: 'email', op: 'contains', value: '77' }),
      }),
    3,
  );
  await timed(
    'segment preview: first name equals Thandi',
    () =>
      json('POST', '/api/segments/preview', {
        body: def({ kind: 'first_name', op: 'equals', value: 'Thandi' }),
      }),
    3,
  );
  await timed('analytics overview (30 days)', () => json('GET', '/api/analytics/overview'), 3);
  await timed('campaigns list', () => json('GET', '/api/campaigns'));
  await timed(
    `export all contacts (CSV)`,
    async () => {
      const res = await api('GET', '/api/contacts/export.csv');
      let bytes = 0;
      for await (const chunk of res.body) bytes += chunk.length;
      return bytes;
    },
    2,
  ).then((b) => console.log(`  export size ${(b / 1048576).toFixed(1)} MB`));
}

// --- campaign ---------------------------------------------------------------
// The campaign goes to every test contact: only ever into Mailpit.
function requireMailpit() {
  let env = '';
  try {
    env = execFileSync(
      'docker',
      ['exec', WORKER_CONTAINER, 'sh', '-c', 'echo "$DELIVERY_PROVIDER|$DELIVERY_SMTP_HOST"'],
      { encoding: 'utf8' },
    ).trim();
  } catch {
    throw new Error(`cannot read the worker's settings (${WORKER_CONTAINER})`);
  }
  if (env !== 'smtp|mailpit')
    throw new Error(`refusing to send: the worker delivers through "${env}", not Mailpit`);
}
async function campaign() {
  requireMailpit();
  uuid(state.audienceId, 'audience id');
  const created = await json('POST', '/api/campaigns', {
    body: {
      name: `Load test ${new Date().toISOString().slice(11, 19)}`,
      source: { type: 'library', key: 'monthly-newsletter' },
    },
  });
  const id = uuid(created.campaign?.id ?? created.id, 'campaign id');
  // The library template leaves its image and links for the sender to fill in
  // (the checks refuse to send without them): fill them as a person would.
  const campaignRow = await json('GET', `/api/campaigns/${id}`);
  const design = await json('GET', `/api/designs/${campaignRow.designId}`);
  (function fill(o) {
    if (!o || typeof o !== 'object') return;
    for (const [k, v] of Object.entries(o)) {
      if (v === '' && k === 'src') o[k] = 'https://picsum.photos/600/300';
      else if (v === '' && k === 'href') o[k] = 'https://example.com/offer?ref=newsletter';
      else fill(v);
    }
  })(design.document);
  await json('PUT', `/api/designs/${design.id}`, {
    body: { revision: design.revision, document: design.document },
  });
  await api('PATCH', `/api/campaigns/${id}`, {
    body: {
      fromName: 'Load Test',
      fromEmail: `news@${state.domain ?? 'loadtest.example.com'}`,
      subject: 'Load test {{contact.first_name}}',
      audienceId: state.audienceId,
      trackOpens: true,
      trackClicks: true,
    },
  });
  const recipients = Number(
    psql(
      `select count(*) from audience_memberships ca join contacts c on c.id = ca.contact_id
      where ca.audience_id = '${state.audienceId}' and ca.status = 'subscribed' and c.email_status = 'active'`,
    ),
  );
  const t0 = now();
  await json('POST', `/api/campaigns/${id}/schedule`, {
    body: { sendAt: 'now', confirmRecipients: recipients },
  });
  console.log(`campaign: ${id} sending to ${recipients}`);
  let lastSent = -1;
  let frozenAt;
  for (;;) {
    await sleep(5000);
    const row = psql(
      `select c.status || ',' || count(r.*) filter (where r.status = 'sent') || ',' || count(r.*) filter (where r.status = 'failed') || ',' || count(r.*)
         from campaigns c left join campaign_recipients r on r.campaign_id = c.id where c.id = '${id}' group by c.status`,
    );
    const [status, sent, failed, frozen] = row.split(',');
    if (!frozenAt && Number(frozen) >= recipients) {
      frozenAt = now();
      console.log(`campaign: ${frozen} recipients frozen after ${secs(frozenAt - t0)}`);
    }
    if (Number(sent) !== lastSent) {
      console.log(
        `campaign: ${secs(now() - t0).padStart(8)}  ${status}  sent ${sent}  failed ${failed}`,
      );
      lastSent = Number(sent);
    }
    if (['completed', 'failed', 'cancelled', 'paused'].includes(status)) {
      const elapsed = now() - (frozenAt ?? t0);
      console.log(
        `campaign: ${status}; ${sent} sent, ${failed} failed; ${secs(now() - t0)} in all, ${Math.round(Number(sent) / (elapsed / 1000))} messages/s after freezing`,
      );
      break;
    }
  }
}

// --- concurrent users -------------------------------------------------------
async function users(vus, seconds, thinkMs) {
  // Through the API, so this also runs in a container with no docker access.
  const listed = await json('GET', '/api/campaigns');
  const campaignRow = (listed.items ?? listed.campaigns ?? listed)[0]?.id;
  const mix = [
    [30, 'GET', '/api/contacts?limit=50'],
    [10, 'GET', '/api/contacts?limit=50&search=Nkosi'],
    [10, 'GET', '/api/auth/me'],
    [10, 'GET', '/api/campaigns'],
    [10, 'GET', '/api/audiences'],
    [10, 'GET', '/api/designs'],
    [10, 'GET', '/api/automations'],
    ...(campaignRow ? [[10, 'GET', `/api/campaigns/${campaignRow}`]] : []),
  ];
  const weight = mix.reduce((n, m) => n + m[0], 0);
  const pick = () => {
    let r = Math.random() * weight;
    for (const m of mix) if ((r -= m[0]) < 0) return m;
    return mix[0];
  };
  const latencies = [];
  const statuses = {};
  const end = now() + seconds * 1000;
  const loop = async () => {
    await sleep(Math.random() * (thinkMs || 100));
    while (now() < end) {
      const [, method, path] = pick();
      const t = now();
      try {
        const res = await api(method, path, { allow: [429, 500, 502, 503, 504] });
        await res.arrayBuffer();
        statuses[res.status] = (statuses[res.status] ?? 0) + 1;
        if (res.ok) latencies.push(now() - t);
      } catch {
        statuses.error = (statuses.error ?? 0) + 1;
      }
      if (thinkMs) await sleep(thinkMs * (0.5 + Math.random()));
    }
  };
  const t0 = now();
  await Promise.all(Array.from({ length: vus }, loop));
  const elapsed = (now() - t0) / 1000;
  const n = Object.values(statuses).reduce((a, b) => a + b, 0);
  console.log(`users: ${vus} virtual users, ${seconds} s, think ${thinkMs} ms, against ${BASE}`);
  console.log(
    `users: ${n} requests, ${(n / elapsed).toFixed(1)}/s; statuses ${JSON.stringify(statuses)}`,
  );
  console.log(
    `users: latency of successful requests p50 ${pct(latencies, 50).toFixed(0)} ms, p95 ${pct(latencies, 95).toFixed(0)} ms, p99 ${pct(latencies, 99).toFixed(0)} ms, max ${latencies.length ? maxOf(latencies).toFixed(0) : 'n/a'} ms`,
  );
}

// --- main -------------------------------------------------------------------
const [cmd, a, b, c] = process.argv.slice(2);
const needsState = cmd !== 'setup' && cmd !== undefined;
if (needsState && !state.cookie) throw new Error('run setup first');
if (needsState) uuid(state.organisationId, 'organisation id in the state file');
switch (cmd) {
  case 'setup':
    await setup();
    break;
  case 'fix-plan':
    enterprisePlanAndDomain();
    break;
  case 'import':
    if (b !== undefined && !/^[a-z0-9]+$/.test(b)) throw new Error('prefix: letters and digits');
    await importContacts(positive(a ?? 100000, 'rows'), b ?? 'person');
    break;
  case 'queries':
    await queries();
    break;
  case 'campaign':
    await campaign();
    break;
  case 'users':
    await users(
      positive(a ?? 50, 'virtual users'),
      positive(b ?? 60, 'seconds'),
      c === '0' ? 0 : positive(c ?? 2000, 'think-ms'),
    );
    break;
  default:
    console.log(
      'usage: run.mjs setup | fix-plan | import N [PREFIX] | queries | campaign | users VUS SECONDS [THINK_MS]',
    );
}
