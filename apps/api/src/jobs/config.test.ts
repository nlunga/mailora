import { describe, expect, it } from 'vitest';
import { deliveryProviderConfig, loadWorkerConfig, mailTransportConfig } from './config.js';

const base = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  APP_ORIGIN: 'https://app.example.com',
};
/** Production settings that are not under test. */
const delivery = {
  UNSUBSCRIBE_SECRET: 'test-only-secret-'.padEnd(40, 'x'),
  DELIVERY_SMTP_HOST: 'smtp.delivery.example.com',
};

describe('worker configuration', () => {
  it('defaults to a local SMTP catcher outside production', () => {
    const config = loadWorkerConfig({ ...base, NODE_ENV: 'development' });
    expect(mailTransportConfig(config)).toMatchObject({
      kind: 'smtp',
      host: '127.0.0.1',
      port: 1025,
      requireTLS: false,
    });
  });

  it('requires TLS for SMTP in production unless using implicit TLS', () => {
    const starttls = loadWorkerConfig({
      ...base,
      ...delivery,
      NODE_ENV: 'production',
      SMTP_HOST: 'smtp.example.com',
    });
    expect(mailTransportConfig(starttls)).toMatchObject({ requireTLS: true, secure: false });
    const implicit = loadWorkerConfig({
      ...base,
      ...delivery,
      NODE_ENV: 'production',
      SMTP_HOST: 'smtp.example.com',
      SMTP_PORT: '465',
      SMTP_SECURE: 'true',
    });
    expect(mailTransportConfig(implicit)).toMatchObject({ requireTLS: false, secure: true });
  });

  it('configures campaign delivery: a local catcher by default, TLS and a secret in production', () => {
    const dev = loadWorkerConfig({ ...base, NODE_ENV: 'development' });
    expect(deliveryProviderConfig(dev)).toMatchObject({
      kind: 'smtp',
      host: '127.0.0.1',
      port: 1025,
      requireTLS: false,
    });
    const prod = loadWorkerConfig({ ...base, ...delivery, NODE_ENV: 'production', SMTP_HOST: 'h' });
    expect(deliveryProviderConfig(prod)).toMatchObject({
      kind: 'smtp',
      host: 'smtp.delivery.example.com',
      requireTLS: true,
    });
    expect(() => loadWorkerConfig({ ...base, NODE_ENV: 'production', SMTP_HOST: 'h' })).toThrow(
      /UNSUBSCRIBE_SECRET must be set[\s\S]*DELIVERY_SMTP_HOST must be set/,
    );
    expect(() => loadWorkerConfig({ ...base, UNSUBSCRIBE_SECRET: 'too-short' })).toThrow(
      /UNSUBSCRIBE_SECRET/,
    );
    // Empty (as copied from .env.example) means unset: the development default.
    expect(() => loadWorkerConfig({ ...base, UNSUBSCRIBE_SECRET: '' })).not.toThrow();
    expect(() =>
      loadWorkerConfig({
        ...base,
        NODE_ENV: 'production',
        SMTP_HOST: 'h',
        UNSUBSCRIBE_SECRET: '',
        DELIVERY_SMTP_HOST: 'd',
      }),
    ).toThrow(/UNSUBSCRIBE_SECRET must be set/);
    const ses = loadWorkerConfig({
      ...base,
      DELIVERY_PROVIDER: 'ses',
      SES_REGION: 'eu-west-1',
      SES_CONFIGURATION_SET: 'mailora-events',
    });
    expect(deliveryProviderConfig(ses)).toEqual({
      kind: 'ses',
      region: 'eu-west-1',
      configurationSet: 'mailora-events',
    });
    expect(() => loadWorkerConfig({ ...base, DELIVERY_PROVIDER: 'ses' })).toThrow(/SES_REGION/);
    expect(() =>
      loadWorkerConfig({ ...base, DELIVERY_PROVIDER: 'ses', SES_REGION: 'not a region' }),
    ).toThrow(/SES_REGION/);
  });

  it('refuses unsafe production settings, naming each problem', () => {
    expect(() =>
      loadWorkerConfig({ ...base, NODE_ENV: 'production', APP_ORIGIN: 'http://app.example.com' }),
    ).toThrow(/SMTP_HOST must be set[\s\S]*APP_ORIGIN must use https/);
    expect(() =>
      loadWorkerConfig({ ...base, NODE_ENV: 'production', MAIL_TRANSPORT: 'log' }),
    ).toThrow(/MAIL_TRANSPORT=log is not allowed/);
  });

  it('never echoes secret values in errors', () => {
    try {
      loadWorkerConfig({ ...base, NODE_ENV: 'production', SMTP_PASSWORD: 'hunter2-secret' });
      expect.unreachable();
    } catch (err) {
      expect(String(err)).not.toContain('hunter2-secret');
    }
  });
});
