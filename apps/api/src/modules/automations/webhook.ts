/**
 * Webhook steps (ADR-0013). A team member chooses the address, so the request
 * is treated as untrusted outbound traffic (server-side request forgery):
 *
 * - HTTPS on port 443 only, with the certificate checked for the host name;
 * - the host is resolved once, every address must be public (no loopback,
 *   private, link-local, carrier-grade NAT, multicast, documentation or
 *   IPv4-in-IPv6 forms of those), and the connection goes to the checked
 *   address, so a second DNS answer cannot point it elsewhere (rebinding);
 * - redirects are not followed (a 3xx is a failure);
 * - five seconds for the whole exchange, DNS included, and at most 64 KB of
 *   reply read.
 *
 * The body is signed: `Mailora-Signature: t=<unix seconds>,v1=<hex>` where
 * v1 = HMAC-SHA256(secret, `${t}.${body}`), so the receiver can check the
 * request came from this automation and is recent.
 */
import { createHmac } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';

export const WEBHOOK_TIMEOUT_MS = 5000;
export const WEBHOOK_MAX_RESPONSE_BYTES = 64 * 1024;

const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  // ::/96 (unspecified, loopback, IPv4-compatible), ::ffff:0:0/96 (mapped),
  // ::ffff:0:0:0/96 (SIIT) and 64:ff9b::/16 (NAT64) are decided in
  // `isPublicAddress` from the parsed groups, never from how they are written.
  ['100::', 64],
  ['2001::', 32],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
  ['5f00::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6');
}

/**
 * The eight 16-bit groups of an IPv6 address, whatever its spelling (`::`,
 * leading zeros, a dotted IPv4 tail, upper case), or null if it is not one.
 */
export function ipv6Groups(address: string): number[] | null {
  if (isIP(address) !== 6) return null;
  let text = address.toLowerCase();
  const dotted = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (dotted) {
    const bytes = dotted[2]!.split('.').map(Number);
    text =
      dotted[1]! +
      ((bytes[0]! << 8) | bytes[1]!).toString(16) +
      ':' +
      ((bytes[2]! << 8) | bytes[3]!).toString(16);
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  const values = groups.map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  return values.length === 8 && values.every((v) => !Number.isNaN(v)) ? values : null;
}

const ipv4Of = (hi: number, lo: number) => [hi >> 8, hi & 255, lo >> 8, lo & 255].join('.');
const isPublicIpv4 = (address: string) => !blocked.check(address, 'ipv4');

/** Whether a webhook may connect to this address. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return isPublicIpv4(address);
  if (family !== 6) return false;
  // Zone ids only make sense on link-local addresses (they also fail to parse below).
  if (address.includes('%')) return false;
  const g = ipv6Groups(address);
  if (!g) return false;
  const zeros = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
  // ::ffff:0:0/96, IPv4-mapped: as the IPv4 address.
  if (zeros(0, 5) && g[5] === 0xffff) return isPublicIpv4(ipv4Of(g[6]!, g[7]!));
  // The rest of ::/64: unspecified, loopback, the deprecated IPv4-compatible form
  // (::/96) and SIIT (::ffff:0:0:0/96). None is a public destination, and some
  // hosts route the last two to IPv4 (AUD-211).
  if (zeros(0, 4)) return false;
  // 64:ff9b::/96, well-known NAT64: as the IPv4 address. The rest of 64:ff9b::/16
  // (local-use NAT64, 64:ff9b:1::/48) may translate to internal networks.
  if (g[0] === 0x64 && g[1] === 0xff9b) {
    return zeros(2, 6) && isPublicIpv4(ipv4Of(g[6]!, g[7]!));
  }
  return !blocked.check(address, 'ipv6');
}

export type WebhookResult =
  | { ok: true; status: number }
  /** `retry`: worth trying again later (network, timeout, 5xx, 429, 408). */
  | { ok: false; retry: boolean; detail: string; status?: number };

export interface WebhookRequest {
  url: string;
  body: string;
  secret: string;
  /** Unique per step of a run: receivers can drop repeats (delivery is at least once). */
  idempotencyKey: string;
  /** Outbound webhooks (ADR-0015): the event id, the same on every retry. */
  webhookId?: string;
}

export type Lookup = (
  host: string,
  signal?: AbortSignal,
) => Promise<Array<{ address: string; family: number }>>;

/** Per DNS try, and tries per family: well inside the whole exchange's deadline. */
const DNS_TRY_MS = 1500;
const DNS_TRIES = 2;

/**
 * A lookup through c-ares (`Resolver`), not `getaddrinfo`: a name server that
 * never answers holds no libuv threadpool thread (shared with file, zlib and
 * crypto work), and the queries are cancelled when `signal` aborts (AUD-212).
 * It reads DNS only, never /etc/hosts. `servers` is for tests.
 */
export function resolverLookup(servers?: string[]): Lookup {
  return async (host, signal) => {
    const resolver = new Resolver({ timeout: DNS_TRY_MS, tries: DNS_TRIES });
    if (servers) resolver.setServers(servers);
    const cancel = () => resolver.cancel();
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      const [v4, v6] = await Promise.allSettled([resolver.resolve4(host), resolver.resolve6(host)]);
      return [
        ...(v4.status === 'fulfilled' ? v4.value.map((address) => ({ address, family: 4 })) : []),
        ...(v6.status === 'fulfilled' ? v6.value.map((address) => ({ address, family: 6 })) : []),
      ];
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
  };
}

const defaultLookup = resolverLookup();

/** `promise`, or a rejection as soon as `signal` aborts. */
function beforeDeadline<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason as Error);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason as Error);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

/** Why an address cannot be used, or null when it can (checked again before each call). */
export function webhookUrlProblem(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'Enter a full address starting with https://';
  }
  if (url.protocol !== 'https:') return 'Use an https:// address';
  if (url.port !== '' && url.port !== '443') return 'Use the standard HTTPS port (443)';
  if (url.username || url.password) return 'Remove the user name and password from the address';
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && !isPublicAddress(host)) return 'Use a public address';
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host)) {
    return 'Use a public address';
  }
  return null;
}

export function signWebhook(secret: string, body: string, nowSeconds: number): string {
  const v1 = createHmac('sha256', secret).update(`${nowSeconds}.${body}`).digest('hex');
  return `t=${nowSeconds},v1=${v1}`;
}

export async function sendWebhook(
  request: WebhookRequest,
  options: { lookup?: Lookup; now?: () => number; timeoutMs?: number } = {},
): Promise<WebhookResult> {
  const problem = webhookUrlProblem(request.url);
  if (problem) return { ok: false, retry: false, detail: problem };
  const url = new URL(request.url);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  // One deadline for the whole exchange: DNS, connection, request and reply.
  const deadline = AbortSignal.timeout(options.timeoutMs ?? WEBHOOK_TIMEOUT_MS);

  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = isIP(host)
      ? [{ address: host, family: isIP(host) }]
      : await beforeDeadline((options.lookup ?? defaultLookup)(host, deadline), deadline);
  } catch {
    if (deadline.aborted) {
      return { ok: false, retry: true, detail: 'The address did not answer in time (DNS).' };
    }
    return { ok: false, retry: true, detail: 'The address could not be found (DNS).' };
  }
  if (deadline.aborted) {
    return { ok: false, retry: true, detail: 'The address did not answer in time (DNS).' };
  }
  if (addresses.length === 0) {
    return { ok: false, retry: true, detail: 'The address could not be found (DNS).' };
  }
  // Every answer must be public: an attacker's name might mix in a private one.
  if (!addresses.every((a) => isPublicAddress(a.address))) {
    return { ok: false, retry: false, detail: 'The address points to a private network.' };
  }
  const target = addresses[0]!;
  const nowSeconds = Math.floor((options.now ?? Date.now)() / 1000);

  return new Promise<WebhookResult>((resolve) => {
    let settled = false;
    const finish = (result: WebhookResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const req = https.request(
      {
        protocol: 'https:',
        host,
        servername: isIP(host) ? undefined : host,
        port: 443,
        method: 'POST',
        path: `${url.pathname}${url.search}`,
        // Connect to the address checked above, whatever DNS says now.
        lookup: (_hostname, opts, callback) => {
          if (typeof opts === 'object' && opts && 'all' in opts && opts.all) {
            (callback as (e: null, a: Array<{ address: string; family: number }>) => void)(null, [
              target,
            ]);
          } else {
            callback(null, target.address, target.family);
          }
        },
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(request.body),
          'user-agent': 'Mailora-Webhook/1',
          'mailora-signature': signWebhook(request.secret, request.body, nowSeconds),
          'idempotency-key': request.idempotencyKey,
          ...(request.webhookId ? { 'mailora-webhook-id': request.webhookId } : {}),
        },
        signal: deadline,
        agent: false,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        let read = 0;
        res.on('data', (chunk: Buffer) => {
          read += chunk.length;
          // The reply is not used: stop reading a large one.
          if (read > WEBHOOK_MAX_RESPONSE_BYTES) res.destroy();
        });
        const done = () => {
          if (status >= 200 && status < 300) finish({ ok: true, status });
          else if (status >= 300 && status < 400) {
            finish({
              ok: false,
              retry: false,
              detail: `Redirects are not followed (HTTP ${status}).`,
              status,
            });
          } else {
            const retry = status >= 500 || status === 429 || status === 408;
            finish({ ok: false, retry, detail: `The address replied HTTP ${status}.`, status });
          }
        };
        res.on('end', done);
        res.on('close', done);
        res.on('error', done);
      },
    );
    req.on('error', (err) => {
      const timedOut = deadline.aborted;
      finish({
        ok: false,
        retry: true,
        detail: timedOut
          ? `No reply within ${WEBHOOK_TIMEOUT_MS / 1000} seconds.`
          : `The request failed (${(err as NodeJS.ErrnoException).code ?? err.name}).`,
      });
    });
    req.end(request.body);
  });
}
