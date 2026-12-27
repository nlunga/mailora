import { describe, expect, it } from 'vitest';
import { classifyStatus, deliveryStatusPart, parseDeliveryStatus, readReport } from './dsn.js';

const report = (recipient: string, extra = '') =>
  [
    'Reporting-MTA: dns; mx.example.net',
    'Arrival-Date: Sun, 20 Dec 2026 09:59:00 +0000',
    '',
    `Final-Recipient: rfc822; ${recipient}`,
    'Action: failed',
    'Status: 5.1.1',
    'Last-Attempt-Date: Sun, 27 Dec 2026 09:59:00 +0000',
    'Diagnostic-Code: smtp; 550 5.1.1 User unknown,',
    '  no such mailbox',
    extra,
  ].join('\r\n');
const read = (text: string) => readReport(parseDeliveryStatus(text));

describe('delivery status notifications (ADR-0031)', () => {
  it('reads the per-recipient fields, unfolding long lines', () => {
    expect(parseDeliveryStatus(report('Ann@Example.org')).recipients).toEqual([
      {
        addresses: ['ann@example.org'],
        action: 'failed',
        status: '5.1.1',
        lastAttempt: new Date('2026-12-27T09:59:00Z'),
      },
    ]);
    expect(read(report('Ann@Example.org'))).toEqual({
      kind: 'bounce',
      addresses: ['ann@example.org'],
      event: {
        type: 'Bounce',
        messageIds: [],
        recipient: null,
        bounceType: 'Permanent',
        bounceSubType: 'NoEmail',
        complaintFeedbackType: null,
        // The last attempt, not when the message first arrived (AUD-540).
        timestamp: new Date('2026-12-27T09:59:00Z'),
        sentAt: null,
      },
    });
  });

  it('keeps the original recipient and the final one, for forwarded mail (AUD-534)', () => {
    const forwarded = parseDeliveryStatus(
      'Reporting-MTA: dns; x\n\nOriginal-Recipient: rfc822;ann@company.example\nFinal-Recipient: rfc822; ann@gmail.example\nAction: failed\nStatus: 5.1.1\n',
    );
    expect(forwarded.recipients[0]?.addresses).toEqual([
      'ann@company.example',
      'ann@gmail.example',
    ]);
    const original = read(
      'Reporting-MTA: dns; x\n\nOriginal-Recipient: rfc822;bob@example.org\nAction: failed\nStatus: 4.4.1\n',
    );
    expect(original).toMatchObject({
      kind: 'bounce',
      addresses: ['bob@example.org'],
      event: { bounceType: 'Transient' },
    });
  });

  it('copes with a missing per-message block and comments (AUD-533)', () => {
    const bare = read(
      'Final-Recipient: rfc822; ann@example.org (Ann)\nAction: failed\nStatus: 5.1.1\n',
    );
    expect(bare).toMatchObject({ kind: 'bounce', addresses: ['ann@example.org'] });
    expect(read(report('"ann@example.org"'))).toMatchObject({ addresses: ['ann@example.org'] });
  });

  it('has nothing to apply for delays and successes only', () => {
    expect(read(report('ann@example.org').replace('Action: failed', 'Action: delayed'))).toEqual({
      kind: 'no-failure',
    });
    const delivered = report('ann@example.org')
      .replace('Action: failed', 'Action: delivered')
      .replace('Status: 5.1.1', 'Status: 2.0.0');
    expect(read(delivered)).toEqual({ kind: 'no-failure' });
  });

  it('keeps, never applies, what it does not understand', () => {
    const unreadable = { kind: 'unreadable' };
    // A failure beside a delay is not "nothing to apply".
    const mixed = `${report('ann@example.org')}\r\n\r\nFinal-Recipient: rfc822; bob@example.org\r\nAction: delayed\r\nStatus: 4.4.1`;
    expect(read(mixed)).toEqual(unreadable);
    const two = `${report('ann@example.org')}\r\n\r\nFinal-Recipient: rfc822; bob@example.org\r\nAction: failed\r\nStatus: 5.1.1`;
    expect(read(two)).toEqual(unreadable);
    expect(read(report('ann@example.org').replace('Status: 5.1.1', 'Status: bad'))).toEqual(
      unreadable,
    );
    expect(read(report('ann@example.org').replace('Action: failed', 'Action: odd'))).toEqual(
      unreadable,
    );
    expect(read(report('not an address'))).toEqual(unreadable);
    const x400 =
      'Reporting-MTA: dns; x\n\nFinal-Recipient: x400; /G=ann\nAction: failed\nStatus: 5.1.1\n';
    expect(read(x400)).toEqual(unreadable);
    expect(read('')).toEqual(unreadable);
    expect(read('Reporting-MTA: dns; x\n')).toEqual(unreadable);
  });

  it('does not trust a last attempt in the future', () => {
    const future = report('ann@example.org').replace(
      'Sun, 27 Dec 2026 09:59:00 +0000',
      'Fri, 1 Jan 2100 00:00:00 +0000',
    );
    const reading = read(future);
    expect(reading.kind === 'bounce' && reading.event.timestamp).toBeNull();
  });

  it('is hard only for codes about the address (AUD-531)', () => {
    const hard = (bounceSubType: string) => ({ bounceType: 'Permanent', bounceSubType });
    const soft = (bounceSubType: string) => ({ bounceType: 'Transient', bounceSubType });
    const cases: Array<[string, ReturnType<typeof hard>]> = [
      ['5.1.1', hard('NoEmail')],
      ['5.1.2', hard('NoEmail')],
      ['5.1.10', hard('NoEmail')],
      ['5.0.0', hard('General')],
      ['5.2.1', hard('General')],
      ['5.2.2', soft('MailboxFull')],
      ['4.2.2', soft('MailboxFull')],
      ['5.3.4', soft('MessageTooLarge')],
      ['5.7.1', soft('ContentRejected')],
      ['5.7.26', soft('ContentRejected')],
      ['5.6.0', soft('ContentRejected')],
      ['4.7.0', soft('ContentRejected')],
      // The sender (Mailora's bounce domain), not the recipient.
      ['5.1.7', soft('SenderOrRouting')],
      ['5.1.8', soft('SenderOrRouting')],
      ['5.5.2', soft('SenderOrRouting')],
      // Trouble on the way: a domain down past the relay's retry time.
      ['5.4.7', soft('General')],
      ['5.4.4', soft('General')],
      ['5.3.2', soft('General')],
      ['4.4.7', soft('General')],
    ];
    for (const [code, expected] of cases) expect(classifyStatus(code), code).toEqual(expected);
  });

  it('finds the delivery status inside a multipart/report only', () => {
    const tree = {
      type: 'multipart/report',
      childNodes: [
        { part: '1', type: 'text/plain' },
        { part: '2', type: 'Message/Delivery-Status' },
        { part: '3', type: 'text/rfc822-headers' },
      ],
    };
    expect(deliveryStatusPart(tree)).toBe('2');
    expect(
      deliveryStatusPart({
        type: 'multipart/report',
        childNodes: [{ part: '1', type: 'message/global-delivery-status' }],
      }),
    ).toBe('1');
    expect(deliveryStatusPart({ ...tree, type: 'multipart/mixed' })).toBeNull();
    expect(deliveryStatusPart({ type: 'multipart/report', childNodes: [] })).toBeNull();
    // Buried too deep: not looked for.
    let deep: { type: string; part?: string; childNodes?: unknown[] } = {
      part: '1.1.1.1.1',
      type: 'message/delivery-status',
    };
    for (let i = 0; i < 5; i += 1) deep = { type: 'multipart/mixed', childNodes: [deep] };
    expect(
      deliveryStatusPart({ type: 'multipart/report', childNodes: [deep] } as never),
    ).toBeNull();
  });
});
