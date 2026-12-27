/**
 * "Import from address" (ADR-0022): fetch an image from a public https://
 * address with the same protection as webhooks (ADR-0013): only public
 * addresses (every DNS answer checked, the connection pinned to the checked
 * address), the standard port, one deadline for the whole exchange, a size
 * cap while reading, and redirects followed only to addresses that pass the
 * same checks (at most three).
 */
import https from 'node:https';
import { isIP } from 'node:net';
import { IMAGE_LIMITS } from '@mailora/shared';
import {
  isPublicAddress,
  resolverLookup,
  webhookUrlProblem,
  type Lookup,
} from '../automations/webhook.js';

export type { Lookup };

export const IMPORT_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 3;

export type FetchResult =
  | { ok: true; body: Buffer; finalUrl: string }
  | { ok: false; status: 400 | 413 | 422 | 502; detail: string };

const defaultLookup = resolverLookup();

export async function fetchImage(
  rawUrl: string,
  options: {
    lookup?: Lookup;
    timeoutMs?: number;
    maxBytes?: number;
    /** Also used for RSS feeds (ADR-0029), which ask for XML. */
    accept?: string;
    userAgent?: string;
  } = {},
): Promise<FetchResult> {
  const timeoutMs = options.timeoutMs ?? IMPORT_TIMEOUT_MS;
  const deadline = AbortSignal.timeout(timeoutMs);
  let url = rawUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const result = await fetchOnce(url, deadline, timeoutMs, options);
    if (result.kind === 'redirect') {
      if (hop === MAX_REDIRECTS) {
        return { ok: false, status: 422, detail: 'The address redirects too many times.' };
      }
      url = result.location;
      continue;
    }
    return result.result;
  }
  return { ok: false, status: 422, detail: 'The address redirects too many times.' };
}

type Once = { kind: 'redirect'; location: string } | { kind: 'done'; result: FetchResult };

async function fetchOnce(
  raw: string,
  deadline: AbortSignal,
  timeoutMs: number,
  options: { lookup?: Lookup; maxBytes?: number; accept?: string; userAgent?: string },
): Promise<Once> {
  const done = (result: FetchResult): Once => ({ kind: 'done', result });
  const problem = webhookUrlProblem(raw);
  if (problem) return done({ ok: false, status: 400, detail: problem });
  const url = new URL(raw);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = isIP(host)
      ? [{ address: host, family: isIP(host) }]
      : await (options.lookup ?? defaultLookup)(host, deadline);
  } catch {
    return done({ ok: false, status: 502, detail: 'The address could not be found.' });
  }
  if (deadline.aborted) {
    return done({ ok: false, status: 502, detail: 'The address did not answer in time.' });
  }
  if (addresses.length === 0) {
    return done({ ok: false, status: 502, detail: 'The address could not be found.' });
  }
  if (!addresses.every((a) => isPublicAddress(a.address))) {
    return done({ ok: false, status: 400, detail: 'The address points to a private network.' });
  }
  const target = addresses[0]!;
  const maxBytes = options.maxBytes ?? IMAGE_LIMITS.maxInputBytes;

  return new Promise<Once>((resolve) => {
    let settled = false;
    const finish = (value: Once) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const req = https.request(
      {
        protocol: 'https:',
        host,
        servername: isIP(host) ? undefined : host,
        port: 443,
        method: 'GET',
        path: `${url.pathname}${url.search}`,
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
          accept: options.accept ?? 'image/*',
          'user-agent': options.userAgent ?? 'Mailora-ImageImport/1',
        },
        signal: deadline,
        agent: false,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          let next: string;
          try {
            next = new URL(res.headers.location, url).toString();
          } catch {
            finish(
              done({ ok: false, status: 422, detail: 'The address redirects somewhere invalid.' }),
            );
            return;
          }
          finish({ kind: 'redirect', location: next });
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          finish(done({ ok: false, status: 422, detail: `The address replied HTTP ${status}.` }));
          return;
        }
        const declared = Number(res.headers['content-length']);
        if (Number.isFinite(declared) && declared > maxBytes) {
          res.destroy();
          finish(done(tooLarge(maxBytes)));
          return;
        }
        const chunks: Buffer[] = [];
        let read = 0;
        res.on('data', (chunk: Buffer) => {
          read += chunk.length;
          if (read > maxBytes) {
            res.destroy();
            finish(done(tooLarge(maxBytes)));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () =>
          finish(done({ ok: true, body: Buffer.concat(chunks), finalUrl: url.toString() })),
        );
        res.on('error', () =>
          finish(
            done({
              ok: false,
              status: 502,
              detail: deadline.aborted ? timedOut(timeoutMs) : 'The download was interrupted.',
            }),
          ),
        );
      },
    );
    req.on('error', () =>
      finish(
        done({
          ok: false,
          status: 502,
          detail: deadline.aborted ? timedOut(timeoutMs) : 'The address could not be reached.',
        }),
      ),
    );
    req.end();
  });
}

const timedOut = (timeoutMs: number) => {
  const seconds = Math.max(1, Math.round(timeoutMs / 1000));
  return `The address did not answer within ${seconds} second${seconds === 1 ? '' : 's'}.`;
};

const tooLarge = (maxBytes: number): FetchResult => ({
  ok: false,
  status: 413,
  detail: `The image is larger than ${maxBytes / 1024 / 1024} MB.`,
});
