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
});
