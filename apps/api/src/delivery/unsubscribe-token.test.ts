import { describe, expect, it } from 'vitest';
import { signUnsubscribeToken, verifyUnsubscribeToken } from './unsubscribe-token.js';

const SECRET = 'unit-test-secret-'.padEnd(40, 'x');
const target = {
  organisationId: '0b6f3c1e-1d2a-4f3b-9c4d-5e6f7a8b9c0d',
  campaignId: '1c7a4d2f-2e3b-4a4c-8d5e-6f7a8b9c0d1e',
  contactId: '2d8b5e3a-3f4c-4b5d-9e6f-7a8b9c0d1e2f',
};

describe('unsubscribe tokens', () => {
  it('round-trips ids in a short, URL-safe token', () => {
    const token = signUnsubscribeToken(SECRET, target);
    expect(token).toMatch(/^[A-Za-z0-9_-]{87}$/);
    expect(verifyUnsubscribeToken(SECRET, token)).toEqual(target);
  });

  it('refuses another secret, any altered character, and malformed input', () => {
    const token = signUnsubscribeToken(SECRET, target);
    expect(verifyUnsubscribeToken('another-secret-'.padEnd(40, 'y'), token)).toBeNull();
    for (let i = 0; i < token.length; i++) {
      const c = token[i] === 'A' ? 'B' : 'A';
      const altered = token.slice(0, i) + c + token.slice(i + 1);
      // The last character carries 2 spare bits: an edit that decodes to the
      // same bytes is the same token, not a forgery.
      if (Buffer.from(altered, 'base64url').equals(Buffer.from(token, 'base64url'))) continue;
      expect(verifyUnsubscribeToken(SECRET, altered), `position ${i}`).toBeNull();
    }
    expect(verifyUnsubscribeToken(SECRET, token.slice(1))).toBeNull();
    expect(verifyUnsubscribeToken(SECRET, `${token}A`)).toBeNull();
    expect(verifyUnsubscribeToken(SECRET, 'test')).toBeNull();
    expect(verifyUnsubscribeToken(SECRET, '!'.repeat(87))).toBeNull();
  });

  it('does not accept ids that are not UUIDs', () => {
    expect(() => signUnsubscribeToken(SECRET, { ...target, contactId: 'nope' })).toThrow();
  });
});
