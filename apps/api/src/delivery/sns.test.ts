import { describe, expect, it, vi } from 'vitest';
import { CERT_URL, TEST_TOPIC, createSnsSigner, sesEvent } from '../../test/sns-signer.js';
import { createCertificateFetcher, isSnsUrl, parseSesEvent, verifySnsMessage } from './sns.js';

const signer = createSnsSigner();
const certs = async () => signer.certificate;

describe('SNS verification', () => {
  it('accepts genuine messages signed with either signature version', async () => {
    for (const version of ['1', '2'] as const) {
      const m = signer.sign({ Type: 'Notification', Message: '{}', Subject: 'Hi' }, version);
      expect(await verifySnsMessage(m, [TEST_TOPIC], certs)).toEqual({ ok: true });
    }
    const confirm = signer.sign({
      Type: 'SubscriptionConfirmation',
      Message: 'Confirm',
      SubscribeURL: 'https://sns.eu-west-1.amazonaws.com/?Action=ConfirmSubscription&Token=t',
      Token: 't',
    });
    expect(await verifySnsMessage(confirm, [TEST_TOPIC], certs)).toEqual({ ok: true });
  });

  it('refuses altered messages, unknown topics and certificates from elsewhere', async () => {
    const m = signer.sign({ Type: 'Notification', Message: '{"a":1}' });
    expect(await verifySnsMessage({ ...m, Message: '{"a":2}' }, [TEST_TOPIC], certs)).toEqual({
      ok: false,
      reason: 'signature',
    });
    expect(
      await verifySnsMessage(m, ['arn:aws:sns:eu-west-1:123456789012:other'], certs),
    ).toMatchObject({ reason: 'topic' });
    const evil = signer.sign({
      Type: 'Notification',
      Message: '{}',
      SigningCertURL: 'https://attacker.example/sns.pem',
    });
    const fetcher = vi.fn(certs);
    expect(await verifySnsMessage(evil, [TEST_TOPIC], fetcher)).toMatchObject({
      reason: 'certificate_url',
    });
    expect(fetcher).not.toHaveBeenCalled();
    const broken = async () => {
      throw new Error('unreachable');
    };
    expect(await verifySnsMessage(m, [TEST_TOPIC], broken)).toMatchObject({
      reason: 'certificate',
    });
  });

  it('only treats HTTPS SNS hosts as SNS', () => {
    expect(isSnsUrl(CERT_URL, 'certificate')).toBe(true);
    expect(
      isSnsUrl(
        'https://sns.cn-north-1.amazonaws.com.cn/SimpleNotificationService-abc123.pem',
        'certificate',
      ),
    ).toBe(true);
    // Only the path SNS publishes certificates at.
    for (const path of [
      '/x.pem',
      '/a/SimpleNotificationService-1.pem',
      '/SimpleNotificationService-1.pem?x=1',
    ]) {
      expect(isSnsUrl(`https://sns.eu-west-1.amazonaws.com${path}`, 'certificate')).toBe(false);
    }
    for (const bad of [
      'http://sns.eu-west-1.amazonaws.com/x.pem',
      'https://sns.eu-west-1.amazonaws.com.attacker.example/x.pem',
      'https://sns.eu-west-1.amazonaws.com:8443/x.pem',
      'https://user@sns.eu-west-1.amazonaws.com/x.pem',
      'https://sns.eu-west-1.amazonaws.com/x.txt',
      'https://s3.amazonaws.com/x.pem',
      'not a url',
    ]) {
      expect(isSnsUrl(bad, 'certificate'), bad).toBe(false);
    }
    expect(
      isSnsUrl('https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription', 'subscribe'),
    ).toBe(true);
  });

  it('caches certificates, refuses redirects and non-certificates', async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(init?.redirect).toBe('error');
      return new Response(signer.certificate);
    }) as unknown as typeof fetch;
    const fetcher = createCertificateFetcher(fetchImpl);
    await fetcher(CERT_URL);
    await fetcher(CERT_URL);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const html = createCertificateFetcher(async () => new Response('<html>'));
    await expect(html(CERT_URL)).rejects.toThrow('Not a certificate');
  });
});

describe('SES events', () => {
  it('reads the type, message ids and bounce details, in both formats', () => {
    const bounce = parseSesEvent(
      sesEvent('Bounce', 'ses-1', {
        bounce: {
          bounceType: 'Permanent',
          bounceSubType: 'General',
          timestamp: '2026-12-01T10:00:00Z',
        },
      }),
    );
    expect(bounce).toMatchObject({
      type: 'Bounce',
      messageIds: ['ses-1', 'other@example'],
      bounceType: 'Permanent',
      bounceSubType: 'General',
    });
    expect(bounce?.timestamp?.toISOString()).toBe('2026-12-01T10:00:00.000Z');
    const legacy = parseSesEvent(
      JSON.stringify({
        notificationType: 'Complaint',
        mail: { messageId: 'ses-2' },
        complaint: {},
      }),
    );
    expect(legacy).toMatchObject({ type: 'Complaint', messageIds: ['ses-2'] });
    expect(parseSesEvent(JSON.stringify({ eventType: 'Open', mail: {} }))?.type).toBe('Other');
    expect(parseSesEvent('not json')).toBeNull();
    expect(parseSesEvent('"text"')).toBeNull();
  });

  it('takes the address mailed from the single destination, confirmed by any named recipient', () => {
    const at = (
      type: 'Bounce' | 'Complaint' | 'Delivery' | 'Reject',
      destination: unknown,
      named?: unknown,
    ) => {
      const key = type === 'Complaint' ? 'complaint' : 'bounce';
      const list = type === 'Complaint' ? 'complainedRecipients' : 'bouncedRecipients';
      return parseSesEvent(
        JSON.stringify({
          eventType: type,
          mail: { messageId: 'm', destination },
          [key]: named === undefined ? {} : { [list]: named },
        }),
      )?.recipient;
    };
    // The destination, normalised; a display name is unwrapped.
    expect(at('Bounce', [' Ann@Example.ORG '])).toBe('ann@example.org');
    expect(at('Complaint', ['Ann Example <ann@example.org>'])).toBe('ann@example.org');
    // Confirmed by the named recipients when there are some.
    expect(at('Bounce', ['ann@example.org'], [{ emailAddress: 'ANN@example.org' }])).toBe(
      'ann@example.org',
    );
    expect(
      at(
        'Bounce',
        ['ann@example.org'],
        [{ emailAddress: 'x@y.org' }, { emailAddress: 'ann@example.org' }],
      ),
    ).toBe('ann@example.org');
    // A named recipient that is not the destination (forwarding, a hostile server): nothing.
    expect(at('Bounce', ['ann@example.org'], [{ emailAddress: 'fwd@example.com' }])).toBeNull();
    expect(at('Complaint', ['ann@example.org'], [])).toBeNull();
    expect(at('Bounce', ['ann@example.org'], 'ann@example.org')).toBeNull();
    expect(at('Bounce', ['ann@example.org'], [null, 7, 'ann@example.org'])).toBeNull();
    // Not exactly one valid destination: nothing.
    expect(at('Bounce', ['ann@example.org', 'bob@example.org'])).toBeNull();
    expect(at('Bounce', [])).toBeNull();
    expect(at('Bounce', 'ann@example.org')).toBeNull();
    expect(at('Bounce', [42])).toBeNull();
    expect(at('Bounce', ['not an address'])).toBeNull();
    expect(at('Bounce', ['ü@example.org'])).toBeNull();
    // Deliveries carry the single destination too (ADR-0030); rejects do not.
    expect(at('Delivery', [' Ann@Example.ORG '])).toBe('ann@example.org');
    expect(at('Delivery', ['ann@example.org', 'bob@example.org'])).toBeNull();
    expect(at('Reject', ['ann@example.org'])).toBeNull();
  });
});
