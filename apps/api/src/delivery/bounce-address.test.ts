import { describe, expect, it } from 'vitest';
import { bounceReturnPath, readBounceToken, verifyBounceToken } from './bounce-address.js';

const BASE = 'bounces@bounce.example.com';
const SECRET = 's'.repeat(32);

describe('signed bounce addresses (ADR-0031)', () => {
  const path = bounceReturnPath(BASE, SECRET, 42, 'ann@example.org');

  it('names the recipient row, signed for the address mailed', () => {
    expect(path).toMatch(/^bounces\+42\.[0-9a-f]{20}@bounce\.example\.com$/);
    const token = readBounceToken(BASE, [path])!;
    expect(token.recipientId).toBe(42);
    expect(verifyBounceToken(SECRET, token, 'ann@example.org')).toBe(true);
    // Addresses compare as contacts do: lower-cased.
    expect(verifyBounceToken(SECRET, token, 'ANN@example.org')).toBe(true);
  });

  it('refuses another address, another row, another secret or a changed signature', () => {
    const token = readBounceToken(BASE, [path])!;
    expect(verifyBounceToken(SECRET, token, 'eve@example.org')).toBe(false);
    expect(verifyBounceToken(SECRET, { ...token, recipientId: 43 }, 'ann@example.org')).toBe(false);
    expect(verifyBounceToken('t'.repeat(32), token, 'ann@example.org')).toBe(false);
    const flipped = token.signature.replace(/^./, (c) => (c === '0' ? '1' : '0'));
    expect(verifyBounceToken(SECRET, { ...token, signature: flipped }, 'ann@example.org')).toBe(
      false,
    );
    expect(verifyBounceToken(SECRET, { ...token, signature: 'abc' }, 'ann@example.org')).toBe(
      false,
    );
  });

  it('finds the address in header values, in any case and with a display name', () => {
    expect(readBounceToken(BASE, ['', `Bounces <${path.toUpperCase()}>`])?.recipientId).toBe(42);
    expect(readBounceToken(BASE, [`a@b.c, ${path}`])?.recipientId).toBe(42);
  });

  it('ignores look-alike addresses', () => {
    const token = path.slice('bounces+'.length, path.indexOf('@'));
    for (const other of [
      `xbounces+${token}@bounce.example.com`,
      `bounces+${token}@bounce.example.com.evil.net`,
      `bounces+${token}@evil-bounce.example.com`,
      `bounces+${token}@bounceXexample.com`,
      `bounces+0.${token.split('.')[1]}@bounce.example.com`,
      'bounces@bounce.example.com',
      `bounces+${token}x@bounce.example.com`,
    ]) {
      expect(readBounceToken(BASE, [other]), other).toBeNull();
    }
  });
});
