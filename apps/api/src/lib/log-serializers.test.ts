import { describe, expect, it } from 'vitest';
import { serializeError, serializeRequest } from './log-serializers.js';

describe('serializeError', () => {
  it('redacts bound parameters from query errors, including nested causes', () => {
    const cause = Object.assign(new Error('canceling statement due to statement timeout'), {
      code: '57014',
    });
    const err = new Error(
      'Failed query: insert into "users" ("email","password_hash") values ($1, $2)\nparams: ada@example.com,$argon2id$v=19$secret',
      { cause },
    );
    const out = serializeError(err);
    expect(out.message).toContain('insert into "users"');
    expect(out.message).toContain('params: [redacted]');
    expect(JSON.stringify(out)).not.toContain('ada@example.com');
    expect(JSON.stringify(out)).not.toContain('$argon2id');
    expect(out.cause?.code).toBe('57014');
  });

  it('leaves ordinary errors intact', () => {
    expect(serializeError(new TypeError('boom'))).toMatchObject({
      type: 'TypeError',
      message: 'boom',
    });
  });
});

describe('serializeRequest', () => {
  it('drops the query string, which can carry tokens', () => {
    const out = serializeRequest({
      method: 'GET',
      url: '/api/auth/verify?token=secret-token-value&x=1',
      host: 'mail.example.com',
      ip: '203.0.113.9',
      socket: { remotePort: 4000 },
    });
    expect(out).toEqual({
      method: 'GET',
      url: '/api/auth/verify?[query]',
      host: 'mail.example.com',
      remoteAddress: '203.0.113.9',
      remotePort: 4000,
    });
    expect(JSON.stringify(out)).not.toContain('secret-token-value');
  });

  it('keeps paths without a query as they are', () => {
    expect(serializeRequest({ method: 'POST', url: '/api/contacts' }).url).toBe('/api/contacts');
  });
});
