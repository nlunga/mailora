import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SMTPServer } from 'smtp-server';
import { simpleParser, type ParsedMail } from 'mailparser';
import {
  classifySesError,
  classifySmtpError,
  createDeliveryProvider,
  type DeliveryMessage,
} from './providers.js';
import { generateDkimKey } from './dkim.js';
import { normaliseMessageId } from './message-id.js';

describe('provider error classification', () => {
  it('sorts SMTP errors by what the server said, and by whether the message was handed over', () => {
    expect(classifySmtpError({ code: 'EAUTH', responseCode: 535 })).toMatchObject({
      kind: 'systemic',
    });
    expect(
      classifySmtpError({ code: 'EENVELOPE', responseCode: 550, command: 'MAIL FROM' }),
    ).toMatchObject({ kind: 'systemic', code: 'smtp_550' });
    expect(
      classifySmtpError({ code: 'EENVELOPE', responseCode: 550, command: 'RCPT TO' }),
    ).toMatchObject({ kind: 'refused', code: 'smtp_550' });
    expect(
      classifySmtpError({ code: 'EMESSAGE', responseCode: 554, command: 'DATA' }),
    ).toMatchObject({ kind: 'refused' });
    expect(
      classifySmtpError({ code: 'EENVELOPE', responseCode: 451, command: 'RCPT TO' }),
    ).toMatchObject({ kind: 'temporary', code: 'smtp_451' });
    // "Slow down": 421, or an enhanced 4.7.x status.
    expect(classifySmtpError({ code: 'EENVELOPE', responseCode: 421 })).toMatchObject({
      kind: 'throttled',
    });
    expect(
      classifySmtpError({
        code: 'EENVELOPE',
        responseCode: 451,
        response: '451 4.7.1 Rate limit exceeded, try later',
        command: 'RCPT TO',
      }),
    ).toMatchObject({ kind: 'throttled', code: 'smtp_451' });
    // No session yet: nothing was handed over, so it is safe to retry.
    expect(classifySmtpError({ code: 'EDNS' })).toMatchObject({ kind: 'temporary' });
    expect(
      classifySmtpError({ code: 'ESOCKET', originalCode: 'ECONNREFUSED', command: 'CONN' }),
    ).toMatchObject({ kind: 'temporary', code: 'smtp_econnrefused' });
    expect(
      classifySmtpError({ code: 'ETIMEDOUT', timeoutType: 'GREETING_TIMEOUT', command: 'CONN' }),
    ).toMatchObject({ kind: 'temporary' });
    // Mid-session breaks and idle timeouts can come after the message went:
    // never retried.
    expect(
      classifySmtpError({ code: 'ETIMEDOUT', timeoutType: 'SOCKET_TIMEOUT', command: 'CONN' }),
    ).toMatchObject({ kind: 'unknown', code: 'smtp_etimedout' });
    expect(
      classifySmtpError({ code: 'ESOCKET', originalCode: 'ECONNRESET', command: 'CONN' }),
    ).toMatchObject({ kind: 'unknown' });
    expect(classifySmtpError({ code: 'ECONNECTION' })).toMatchObject({ kind: 'unknown' });
    expect(classifySmtpError(new Error('odd'))).toMatchObject({ kind: 'unknown' });
    expect(classifySmtpError(null)).toMatchObject({ kind: 'unknown' });
  });

  it('sorts SES errors by name, keeping only the name', () => {
    expect(classifySesError({ name: 'ThrottlingException' })).toEqual({
      ok: false,
      kind: 'throttled',
      code: 'ses_ThrottlingException',
    });
    expect(classifySesError({ name: 'TooManyRequestsException' }).kind).toBe('throttled');
    expect(
      classifySesError({ name: 'MessageRejected', message: 'Email address is not verified.' }),
    ).toEqual({ ok: false, kind: 'systemic', code: 'ses_identity_not_verified' });
    expect(classifySesError({ name: 'MessageRejected', message: 'Rejected' })).toEqual({
      ok: false,
      kind: 'refused',
      code: 'ses_MessageRejected',
    });
    for (const name of [
      'AccountSuspendedException',
      'SendingPausedException',
      'MailFromDomainNotVerifiedException',
      'LimitExceededException',
      'UnrecognizedClientException',
    ]) {
      expect(classifySesError({ name }).kind, name).toBe('systemic');
    }
    // Never reached SES: retried.
    expect(classifySesError({ name: 'Error', code: 'ENOTFOUND' }).kind).toBe('temporary');
    // SES may have accepted it (no idempotency key): never retried.
    expect(classifySesError({ name: 'TimeoutError' }).kind).toBe('unknown');
    expect(classifySesError({ name: 'InternalFailure' }).kind).toBe('unknown');
    expect(classifySesError({ name: 'Weird', $metadata: { httpStatusCode: 503 } }).kind).toBe(
      'unknown',
    );
  });

  it('compares message ids without angle brackets', () => {
    expect(normaliseMessageId('<abc@example.com>')).toBe('abc@example.com');
    expect(normaliseMessageId(' 0102-ses-id ')).toBe('0102-ses-id');
    expect(normaliseMessageId('')).toBeNull();
    expect(normaliseMessageId(undefined)).toBeNull();
  });
});

const message: DeliveryMessage = {
  from: { name: 'Alice "Org"', address: 'news@alice.example' },
  replyTo: 'help@alice.example',
  to: 'ann@example.org',
  subject: 'Hello Ann',
  html: '<p>Hello</p>',
  text: 'Hello',
  headers: {
    'List-Unsubscribe': '<https://app.example/api/unsubscribe/abc>',
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  },
};

describe('SMTP adapter', () => {
  const received: ParsedMail[] = [];
  const envelopeFrom: string[] = [];
  let rejectNext: number | null = null;
  const server = new SMTPServer({
    authOptional: true,
    disabledCommands: ['STARTTLS', 'AUTH'],
    logger: false,
    onMailFrom(address, _session, callback) {
      envelopeFrom.push(address.address);
      callback();
    },
    onRcptTo(_address, _session, callback) {
      if (rejectNext !== null) {
        const code = rejectNext;
        rejectNext = null;
        const err = new Error('Mailbox unavailable') as Error & { responseCode: number };
        err.responseCode = code;
        return callback(err);
      }
      callback();
    },
    onData(stream, _session, callback) {
      simpleParser(stream)
        .then((mail) => {
          received.push(mail);
          callback();
        })
        .catch(callback);
    },
  });
  let port = 0;
  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.server.address() as { port: number }).port;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it('sends with the one-click unsubscribe headers and returns the Message-ID', async () => {
    const provider = await createDeliveryProvider({
      kind: 'smtp',
      host: '127.0.0.1',
      port,
      secure: false,
      requireTLS: false,
      maxConnections: 1,
    });
    try {
      const outcome = await provider.send(message);
      expect(outcome.ok).toBe(true);
      const mail = received.at(-1)!;
      expect(outcome.ok && outcome.messageId).toBe(normaliseMessageId(mail.messageId));
      // Raw lines: mailparser folds List-* headers into its own structure.
      const line = (key: string) => mail.headerLines.find((h) => h.key === key)?.line;
      expect(line('list-unsubscribe')).toBe(
        'List-Unsubscribe: <https://app.example/api/unsubscribe/abc>',
      );
      expect(line('list-unsubscribe-post')).toBe(
        'List-Unsubscribe-Post: List-Unsubscribe=One-Click',
      );
      expect(mail.from?.value[0]).toEqual({ name: 'Alice "Org"', address: 'news@alice.example' });
      expect(mail.replyTo?.value[0]?.address).toBe('help@alice.example');

      // A relay refusing the recipient: refused, with a code and no address.
      rejectNext = 550;
      const refused = await provider.send(message);
      expect(refused).toEqual({ ok: false, kind: 'refused', code: 'smtp_550' });
      rejectNext = 451;
      expect(await provider.send(message)).toMatchObject({ ok: false, kind: 'temporary' });
    } finally {
      provider.close();
    }
  });

  it('signs with the sending domain’s DKIM key when given one', async () => {
    const key = await generateDkimKey();
    const provider = await createDeliveryProvider({
      kind: 'smtp',
      host: '127.0.0.1',
      port,
      secure: false,
      requireTLS: false,
      maxConnections: 1,
    });
    try {
      const outcome = await provider.send({
        ...message,
        dkim: {
          domainName: 'alice.example',
          keySelector: key.selector,
          privateKey: key.privateKeyPem,
        },
      });
      expect(outcome.ok).toBe(true);
      const signature = received
        .at(-1)!
        .headerLines.find((h) => h.key === 'dkim-signature')
        ?.line.replace(/\s+/g, ' ');
      expect(signature).toMatch(/\bd=alice\.example;/);
      expect(signature).toContain(`s=${key.selector};`);
      expect(signature).toMatch(/\ba=rsa-sha256;/);
      // Without a key, no signature.
      await provider.send(message);
      expect(received.at(-1)!.headerLines.some((h) => h.key === 'dkim-signature')).toBe(false);
    } finally {
      provider.close();
    }
  });

  it('sends from the signed bounce address when given one (ADR-0031)', async () => {
    const provider = await createDeliveryProvider({
      kind: 'smtp',
      host: '127.0.0.1',
      port,
      secure: false,
      requireTLS: false,
      maxConnections: 1,
    });
    try {
      const returnPath = 'bounces+7.0123456789abcdef0123@bounce.example.com';
      expect((await provider.send({ ...message, returnPath })).ok).toBe(true);
      expect(envelopeFrom.at(-1)).toBe(returnPath);
      // The From header is the sender's own.
      expect(received.at(-1)!.from?.value[0]?.address).toBe('news@alice.example');
      // Without one, the From address is the envelope sender.
      expect((await provider.send(message)).ok).toBe(true);
      expect(envelopeFrom.at(-1)).toBe('news@alice.example');
    } finally {
      provider.close();
    }
  });

  it('reports an unreachable server as temporary', async () => {
    const provider = await createDeliveryProvider({
      kind: 'smtp',
      host: '127.0.0.1',
      port: 1, // nothing listens here
      secure: false,
      requireTLS: false,
      maxConnections: 1,
    });
    try {
      expect(await provider.send(message)).toMatchObject({ ok: false, kind: 'temporary' });
    } finally {
      provider.close();
    }
  });
});

describe('SES adapter (AUD-183)', () => {
  it('sends the raw message without Mailora’s own DKIM signature, in the configuration set', async () => {
    const key = await generateDkimKey();
    const sent: Array<{ input: Record<string, unknown> }> = [];
    const provider = await createDeliveryProvider(
      { kind: 'ses', region: 'eu-west-1', configurationSet: 'mailora-events' },
      {
        sesClient: {
          async send(command) {
            sent.push(command as { input: Record<string, unknown> });
            return { MessageId: 'ses-message-1' };
          },
        },
      },
    );
    try {
      const outcome = await provider.send({
        ...message,
        dkim: {
          domainName: 'alice.example',
          keySelector: key.selector,
          privateKey: key.privateKeyPem,
        },
      });
      expect(outcome).toEqual({ ok: true, messageId: 'ses-message-1' });
      expect(sent).toHaveLength(1);
      const input = sent[0]!.input as {
        ConfigurationSetName?: string;
        Content: { Raw: { Data: Uint8Array | string } };
      };
      expect(input.ConfigurationSetName).toBe('mailora-events');
      const raw = Buffer.from(input.Content.Raw.Data).toString('utf8');
      // SES signs with the domain's key itself (BYODKIM): no second signature.
      expect(raw).not.toMatch(/^dkim-signature:/im);
      expect(raw).toMatch(/^list-unsubscribe-post:/im);
    } finally {
      provider.close();
    }
  });
});
