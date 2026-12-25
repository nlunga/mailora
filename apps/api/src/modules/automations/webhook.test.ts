import { createHmac } from 'node:crypto';
import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import https from 'node:https';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ipv6Groups,
  isPublicAddress,
  resolverLookup,
  sendWebhook,
  signWebhook,
  webhookUrlProblem,
} from './webhook.js';

describe('isPublicAddress', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '198.18.0.1',
    '::1',
    '::',
    'fe80::1',
    'fc00::1',
    'fd12:3456::1',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:169.254.169.254',
    '64:ff9b::10.0.0.1',
    '64:ff9b::a00:1',
    '2001:db8::1',
    '2002:c0a8:101::1',
    // Other spellings and translation forms of internal addresses (AUD-211).
    '::127.0.0.1',
    '::7f00:1',
    '::a9fe:a9fe',
    '::8.8.8.8',
    '0:0:0:0:0:0:7f00:1',
    '::FFFF:7F00:1',
    '0000:0000:0000:0000:0000:ffff:7f00:0001',
    '::ffff:0:7f00:1',
    '::ffff:0:127.0.0.1',
    '::ffff:0:808:808',
    '64:ff9b:1::a00:1',
    '64:ff9b:1::808:808',
    'fec0::1',
    'feff::1',
    '5f00::1',
    '3fff::1',
    'fe80::1%eth0',
    'not-an-address',
  ])('refuses %s', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each([
    '93.184.215.14',
    '8.8.8.8',
    '172.32.0.1',
    '2606:4700::1111',
    '::ffff:8.8.8.8',
    '::ffff:808:808',
    '64:ff9b::8.8.8.8',
    '64:ff9b::808:808',
    '2a00:1450:4001:80b::200e',
  ])('allows %s', (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });

  it('reads IPv6 addresses whatever their spelling', () => {
    const loopbackV4 = [0, 0, 0, 0, 0, 0xffff, 0x7f00, 1];
    expect(ipv6Groups('::ffff:127.0.0.1')).toEqual(loopbackV4);
    expect(ipv6Groups('::FFFF:7f00:0001')).toEqual(loopbackV4);
    expect(ipv6Groups('0:0:0:0:0:ffff:7f00:1')).toEqual(loopbackV4);
    expect(ipv6Groups('::')).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    expect(ipv6Groups('1::')).toEqual([1, 0, 0, 0, 0, 0, 0, 0]);
    expect(ipv6Groups('127.0.0.1')).toBeNull();
  });

  it('refuses URLs whose host is a translated internal address', () => {
    // new URL() rewrites [::127.0.0.1] as [::7f00:1].
    expect(webhookUrlProblem('https://[::127.0.0.1]/')).toMatch(/public/);
    expect(webhookUrlProblem('https://[::ffff:0:7f00:1]/')).toMatch(/public/);
    expect(webhookUrlProblem('https://[fec0::1]/')).toMatch(/public/);
  });
});

/**
 * A DNS server on 127.0.0.1 for tests: answers A queries with `a` (AAAA with
 * no records), or never answers when `a` is null.
 */
async function fakeDns(a: string | null) {
  const socket = dgram.createSocket('udp4');
  socket.on('message', (query, from) => {
    if (a === null) return;
    let end = 12;
    while (query[end] !== 0) end += query[end]! + 1;
    const qtype = query.readUInt16BE(end + 1);
    const question = query.subarray(12, end + 5);
    const answers = qtype === 1 ? 1 : 0;
    const header = Buffer.alloc(12);
    query.copy(header, 0, 0, 2);
    header.writeUInt16BE(0x8180, 2);
    header.writeUInt16BE(1, 4);
    header.writeUInt16BE(answers, 6);
    const answer = Buffer.from([
      0xc0,
      0x0c,
      0,
      1,
      0,
      1,
      0,
      0,
      0,
      60,
      0,
      4,
      ...a.split('.').map(Number),
    ]);
    socket.send(
      Buffer.concat([header, question, ...(answers ? [answer] : [])]),
      from.port,
      from.address,
    );
  });
  await new Promise<void>((resolve) => socket.bind(0, '127.0.0.1', resolve));
  return { server: `127.0.0.1:${socket.address().port}`, close: () => socket.close() };
}

describe('DNS within the deadline (AUD-212)', () => {
  const request = {
    url: 'https://hooks.example.com/in',
    body: '{}',
    secret: 's',
    idempotencyKey: 'k',
  };

  it('resolves through c-ares', async () => {
    const dns = await fakeDns('93.184.215.14');
    try {
      expect(await resolverLookup([dns.server])('hooks.example.com')).toEqual([
        { address: '93.184.215.14', family: 4 },
      ]);
    } finally {
      dns.close();
    }
  });

  it('gives up on a silent name server at the deadline, and cancels the lookup', async () => {
    const dns = await fakeDns(null);
    try {
      const lookup = resolverLookup([dns.server]);
      const started = Date.now();
      const result = await sendWebhook(request, { lookup, timeoutMs: 300 });
      expect(result).toEqual({
        ok: false,
        retry: true,
        detail: 'The address did not answer in time (DNS).',
      });
      // Well before c-ares' own 2 x 1.5 s tries would end.
      expect(Date.now() - started).toBeLessThan(1000);
      // A cancelled lookup ends at once too.
      const controller = new AbortController();
      const pending = lookup('hooks.example.com', controller.signal);
      const cancelledAt = Date.now();
      controller.abort();
      expect(await pending).toEqual([]);
      expect(Date.now() - cancelledAt).toBeLessThan(500);
    } finally {
      dns.close();
    }
  });

  it('bounds any lookup by the deadline', async () => {
    const result = await sendWebhook(request, {
      lookup: () => new Promise(() => undefined),
      timeoutMs: 200,
    });
    expect(result).toEqual(expect.objectContaining({ ok: false, retry: true }));
  });
});

describe('webhookUrlProblem', () => {
  it('needs https on the standard port, without credentials, to a public host', () => {
    expect(webhookUrlProblem('https://hooks.example.com/in?x=1')).toBeNull();
    expect(webhookUrlProblem('https://hooks.example.com:443/in')).toBeNull();
    expect(webhookUrlProblem('http://hooks.example.com/in')).toMatch(/https/);
    expect(webhookUrlProblem('https://hooks.example.com:8443/in')).toMatch(/port/);
    expect(webhookUrlProblem('https://user:pw@hooks.example.com/')).toMatch(/password/);
    expect(webhookUrlProblem('https://127.0.0.1/')).toMatch(/public/);
    expect(webhookUrlProblem('https://[::1]/')).toMatch(/public/);
    expect(webhookUrlProblem('https://localhost/')).toMatch(/public/);
    expect(webhookUrlProblem('https://db.internal/')).toMatch(/public/);
    expect(webhookUrlProblem('not a url')).toMatch(/full address/);
  });
});

describe('sendWebhook', () => {
  const request = {
    url: 'https://hooks.example.com/in',
    body: '{"a":1}',
    secret: 's3cret',
    idempotencyKey: '1-na',
  };

  it('refuses a name that resolves to any private address, without connecting', async () => {
    const lookup = vi.fn(async () => [
      { address: '93.184.215.14', family: 4 },
      { address: '10.0.0.5', family: 4 },
    ]);
    const result = await sendWebhook(request, { lookup });
    expect(lookup).toHaveBeenCalledWith('hooks.example.com', expect.any(AbortSignal));
    expect(result).toEqual({ ok: false, retry: false, detail: expect.stringMatching(/private/) });
  });

  it('retries when the name does not resolve', async () => {
    const result = await sendWebhook(request, {
      lookup: async () => {
        throw Object.assign(new Error('nope'), { code: 'ENOTFOUND' });
      },
    });
    expect(result).toEqual({ ok: false, retry: true, detail: expect.stringMatching(/DNS/) });
  });

  it('refuses a bad address before resolving it', async () => {
    const lookup = vi.fn();
    const result = await sendWebhook({ ...request, url: 'http://hooks.example.com/' }, { lookup });
    expect(result.ok).toBe(false);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('signs the timestamp and body', () => {
    const header = signWebhook('s3cret', '{"a":1}', 1700000000);
    const expected = createHmac('sha256', 's3cret').update('1700000000.{"a":1}').digest('hex');
    expect(header).toBe(`t=1700000000,v1=${expected}`);
  });
});

describe('sendWebhook over the connection', () => {
  afterEach(() => vi.restoreAllMocks());

  const request = {
    url: 'https://hooks.example.com/in?x=1',
    body: '{"a":1}',
    secret: 's3cret',
    idempotencyKey: '1-na',
  };
  const publicLookup = async () => [{ address: '93.184.215.14', family: 4 }];

  type Options = https.RequestOptions & {
    lookup: (h: string, o: object, cb: (...a: unknown[]) => void) => void;
  };
  /** Stands in for https.request: records the options, replies with `reply`. */
  function fakeTransport(reply: () => { status: number; body: Readable }) {
    const seen: { options?: Options; sent?: string } = {};
    vi.spyOn(https, 'request').mockImplementation(((
      options: Options,
      callback: (res: unknown) => void,
    ) => {
      seen.options = options;
      const req = Object.assign(new EventEmitter(), {
        end: (body: string) => {
          seen.sent = body;
          const { status, body: stream } = reply();
          callback(Object.assign(stream, { statusCode: status }));
        },
      });
      return req;
    }) as never);
    return seen;
  }

  it('connects to the checked address, keeps the host name for TLS, and signs', async () => {
    const seen = fakeTransport(() => ({ status: 204, body: Readable.from([]) }));
    // A rebinding resolver: the second answer would be private.
    let calls = 0;
    const lookup = async () =>
      ++calls === 1
        ? [{ address: '93.184.215.14', family: 4 }]
        : [{ address: '127.0.0.1', family: 4 }];
    const result = await sendWebhook(request, { lookup, now: () => 1_700_000_000_000 });
    expect(result).toEqual({ ok: true, status: 204 });
    expect(calls).toBe(1);
    const o = seen.options!;
    expect(o).toMatchObject({
      host: 'hooks.example.com',
      servername: 'hooks.example.com',
      port: 443,
      method: 'POST',
      path: '/in?x=1',
    });
    const one = await new Promise((r) => o.lookup('hooks.example.com', {}, (...a) => r(a)));
    expect(one).toEqual([null, '93.184.215.14', 4]);
    const all = await new Promise((r) =>
      o.lookup('hooks.example.com', { all: true }, (...a) => r(a)),
    );
    expect(all).toEqual([null, [{ address: '93.184.215.14', family: 4 }]]);
    expect(o.headers).toMatchObject({
      'mailora-signature': signWebhook('s3cret', '{"a":1}', 1_700_000_000),
      'idempotency-key': '1-na',
    });
    expect(seen.sent).toBe('{"a":1}');
  });

  it('does not follow redirects', async () => {
    fakeTransport(() => ({ status: 302, body: Readable.from([]) }));
    expect(await sendWebhook(request, { lookup: publicLookup })).toEqual({
      ok: false,
      retry: false,
      detail: 'Redirects are not followed (HTTP 302).',
      status: 302,
    });
  });

  it.each([
    [500, true],
    [503, true],
    [429, true],
    [408, true],
    [400, false],
    [404, false],
    [410, false],
  ])('HTTP %i is retried: %s', async (status, retry) => {
    fakeTransport(() => ({ status, body: Readable.from([]) }));
    expect(await sendWebhook(request, { lookup: publicLookup })).toMatchObject({
      ok: false,
      retry,
    });
  });

  it('stops reading a large reply', async () => {
    let produced = 0;
    const endless = new Readable({
      read() {
        // Ends by itself after 2 MB, so a missing cap fails rather than hangs.
        if (produced >= 2 * 1024 * 1024) return void this.push(null);
        produced += 16 * 1024;
        this.push(Buffer.alloc(16 * 1024));
      },
    });
    fakeTransport(() => ({ status: 200, body: endless }));
    expect(await sendWebhook(request, { lookup: publicLookup })).toEqual({ ok: true, status: 200 });
    expect(produced).toBeLessThan(256 * 1024);
  });
});
