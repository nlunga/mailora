/**
 * Signs SNS messages for tests with a throwaway certificate made by openssl at
 * test time (no private key is committed). Messages are signed exactly as
 * AWS documents, so verification is exercised for real.
 */
import { execFileSync } from 'node:child_process';
import { createSign } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { snsStringToSign, type SnsMessage } from '../src/delivery/sns.js';

export const TEST_TOPIC = 'arn:aws:sns:eu-west-1:123456789012:mailora-ses-events';
export const CERT_URL = 'https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-test.pem';

export function createSnsSigner() {
  const dir = mkdtempSync(join(tmpdir(), 'mailora-sns-'));
  try {
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        join(dir, 'key.pem'),
        '-out',
        join(dir, 'cert.pem'),
        '-days',
        '2',
        '-subj',
        '/CN=sns.test.invalid',
      ],
      { stdio: 'ignore' },
    );
    const key = readFileSync(join(dir, 'key.pem'), 'utf8');
    const certificate = readFileSync(join(dir, 'cert.pem'), 'utf8');
    let counter = 0;
    return {
      certificate,
      sign(
        fields: Partial<SnsMessage> & Pick<SnsMessage, 'Type' | 'Message'>,
        version: '1' | '2' = '2',
      ): SnsMessage {
        const unsigned = {
          MessageId: `msg-${++counter}`,
          TopicArn: TEST_TOPIC,
          Timestamp: new Date().toISOString(),
          SignatureVersion: version,
          SigningCertURL: CERT_URL,
          Signature: '',
          ...fields,
        } as SnsMessage;
        const signer = createSign(version === '2' ? 'RSA-SHA256' : 'RSA-SHA1');
        signer.update(snsStringToSign(unsigned), 'utf8');
        return { ...unsigned, Signature: signer.sign(key, 'base64') };
      },
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** An SES event as SNS carries it (event publishing format), for mail sent `sentAgoMs` ago. */
export function sesEvent(
  type: 'Bounce' | 'Complaint' | 'Delivery' | 'Reject',
  messageId: string,
  extra: Record<string, unknown> = {},
  sentAgoMs = 10 * 60_000,
  /** The address the message went to (Mailora sends each message to one). */
  destination = 'someone@example.org',
) {
  return JSON.stringify({
    eventType: type,
    mail: {
      timestamp: new Date(Date.now() - sentAgoMs).toISOString(),
      messageId,
      destination: [destination],
      commonHeaders: { messageId: '<other@example>' },
    },
    ...extra,
  });
}
