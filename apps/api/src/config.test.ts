import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const base = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  APP_ORIGIN: 'http://localhost:5173/some/path',
};

describe('loadConfig', () => {
  it('normalises APP_ORIGIN to an origin', () => {
    expect(loadConfig(base).appOrigin).toBe('http://localhost:5173');
  });

  it('rejects TRUST_PROXY=true, which would let clients forge their IP', () => {
    expect(() => loadConfig({ ...base, TRUST_PROXY: 'true' })).toThrow(/TRUST_PROXY/);
  });

  it.each([
    ['false', false],
    ['0', false],
    ['1', 1],
    ['127.0.0.1, 10.0.0.0/8', ['127.0.0.1', '10.0.0.0/8']],
  ])('parses TRUST_PROXY=%s', (value, expected) => {
    expect(loadConfig({ ...base, TRUST_PROXY: value }).TRUST_PROXY).toEqual(expected);
  });

  it('requires the absolute session lifetime to cover the idle lifetime', () => {
    expect(() =>
      loadConfig({ ...base, SESSION_TTL_DAYS: '20', SESSION_ABSOLUTE_TTL_DAYS: '10' }),
    ).toThrow(/SESSION_ABSOLUTE_TTL_DAYS/);
  });

  it('reports variable names but never values', () => {
    try {
      loadConfig({ DATABASE_URL: 'not a url but secret-ish', APP_ORIGIN: 'x' });
      expect.fail('should throw');
    } catch (err) {
      expect(String(err)).toContain('DATABASE_URL');
      expect(String(err)).not.toContain('secret-ish');
    }
  });

  it('requires real secrets and verified sending domains in production', () => {
    expect(() => loadConfig({ ...base, NODE_ENV: 'production' })).toThrow(/UNSUBSCRIBE_SECRET/);
    const secrets = {
      UNSUBSCRIBE_SECRET: 'x'.repeat(40),
      DATA_ENCRYPTION_KEY: Buffer.alloc(32, 3).toString('base64'),
      BILLING_PROVIDER: 'paystack',
      PAYSTACK_SECRET_KEY: 'sk_live_0123456789abcdef0123',
    };
    expect(() => loadConfig({ ...base, NODE_ENV: 'production', ...secrets })).not.toThrow();
    // Billing (ADR-0016): never the fake provider, never without a key.
    expect(() =>
      loadConfig({ ...base, NODE_ENV: 'production', ...secrets, BILLING_PROVIDER: 'fake' }),
    ).toThrow(/BILLING_PROVIDER must be paystack/);
    expect(() =>
      loadConfig({ ...base, NODE_ENV: 'production', ...secrets, PAYSTACK_SECRET_KEY: '' }),
    ).toThrow(/PAYSTACK_SECRET_KEY must be set/);
    // A test key would let test cards buy plans on the live site.
    const testKey = { ...secrets, PAYSTACK_SECRET_KEY: 'sk_test_0123456789abcdef0123' };
    expect(() => loadConfig({ ...base, NODE_ENV: 'production', ...testKey })).toThrow(
      /must be a live key/,
    );
    expect(
      loadConfig({ ...base, NODE_ENV: 'production', ...testKey, PAYSTACK_ALLOW_TEST_KEY: 'true' })
        .PAYSTACK_ALLOW_TEST_KEY,
    ).toBe(true);
    expect(() => loadConfig({ ...base, PAYSTACK_SECRET_KEY: 'pk_live_0123456789abcdef' })).toThrow(
      /PAYSTACK_SECRET_KEY/,
    );
    expect(() =>
      loadConfig({ ...base, NODE_ENV: 'production', UNSUBSCRIBE_SECRET: 'x'.repeat(40) }),
    ).toThrow(/DATA_ENCRYPTION_KEY must be set/);
    expect(() =>
      loadConfig({ ...base, NODE_ENV: 'production', ...secrets, SENDING_DOMAIN_POLICY: 'warn' }),
    ).toThrow(/SENDING_DOMAIN_POLICY=warn/);
    expect(() => loadConfig({ ...base, UNSUBSCRIBE_SECRET: 'short' })).toThrow(
      /UNSUBSCRIBE_SECRET/,
    );
  });

  it('takes previous data keys for a rotation, refusing mistakes in production (ADR-0034)', () => {
    const current = Buffer.alloc(32, 3).toString('base64');
    const old = Buffer.alloc(32, 4).toString('base64');
    const older = Buffer.alloc(32, 5).toString('base64');
    expect(loadConfig(base).DATA_ENCRYPTION_KEY_PREVIOUS).toEqual([]);
    expect(
      loadConfig({ ...base, DATA_ENCRYPTION_KEY_PREVIOUS: ` ${old} , ${older},` })
        .DATA_ENCRYPTION_KEY_PREVIOUS,
    ).toEqual([old, older]);
    expect(() => loadConfig({ ...base, DATA_ENCRYPTION_KEY_PREVIOUS: 'short' })).toThrow(
      /DATA_ENCRYPTION_KEY_PREVIOUS/,
    );
    const four = [
      old,
      older,
      Buffer.alloc(32, 6).toString('base64'),
      Buffer.alloc(32, 8).toString('base64'),
    ];
    expect(() => loadConfig({ ...base, DATA_ENCRYPTION_KEY_PREVIOUS: four.join(',') })).toThrow(
      /At most 3/,
    );
    const prod = {
      ...base,
      NODE_ENV: 'production',
      UNSUBSCRIBE_SECRET: 'x'.repeat(40),
      DATA_ENCRYPTION_KEY: current,
      BILLING_PROVIDER: 'paystack',
      PAYSTACK_SECRET_KEY: 'sk_live_0123456789abcdef0123',
    };
    expect(
      loadConfig({ ...prod, DATA_ENCRYPTION_KEY_PREVIOUS: old }).DATA_ENCRYPTION_KEY_PREVIOUS,
    ).toEqual([old]);
    expect(() => loadConfig({ ...prod, DATA_ENCRYPTION_KEY_PREVIOUS: current })).toThrow(
      /must not repeat DATA_ENCRYPTION_KEY/,
    );
    expect(() =>
      loadConfig({ ...prod, DATA_ENCRYPTION_KEY_PREVIOUS: Buffer.alloc(32, 7).toString('base64') }),
    ).toThrow(/must not hold the development key/);
    // A config error never repeats a key.
    try {
      loadConfig({ ...prod, DATA_ENCRYPTION_KEY_PREVIOUS: current });
    } catch (err) {
      expect(String(err)).not.toContain(current);
    }
  });

  it('parses the SNS topics allowed to post SES events', () => {
    expect(loadConfig(base).SES_SNS_TOPIC_ARNS).toEqual([]);
    const arns =
      'arn:aws:sns:eu-west-1:123456789012:ses-events, arn:aws:sns:us-east-1:123456789012:other';
    expect(loadConfig({ ...base, SES_SNS_TOPIC_ARNS: arns }).SES_SNS_TOPIC_ARNS).toEqual([
      'arn:aws:sns:eu-west-1:123456789012:ses-events',
      'arn:aws:sns:us-east-1:123456789012:other',
    ]);
    expect(() => loadConfig({ ...base, SES_SNS_TOPIC_ARNS: 'https://evil.example' })).toThrow(
      /SES_SNS_TOPIC_ARNS/,
    );
  });
});
