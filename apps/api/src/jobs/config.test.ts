import { describe, expect, it } from 'vitest';
import { loadWorkerConfig, mailTransportConfig } from './config.js';

const base = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  APP_ORIGIN: 'https://app.example.com',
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
      NODE_ENV: 'production',
      SMTP_HOST: 'smtp.example.com',
    });
    expect(mailTransportConfig(starttls)).toMatchObject({ requireTLS: true, secure: false });
    const implicit = loadWorkerConfig({
      ...base,
      NODE_ENV: 'production',
      SMTP_HOST: 'smtp.example.com',
      SMTP_PORT: '465',
      SMTP_SECURE: 'true',
    });
    expect(mailTransportConfig(implicit)).toMatchObject({ requireTLS: false, secure: true });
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
