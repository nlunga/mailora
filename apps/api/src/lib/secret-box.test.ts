import { createPrivateKey, createPublicKey, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { generateDkimKey, pemBody } from '../delivery/dkim.js';
import {
  DEV_DATA_ENCRYPTION_KEY,
  createSecretBox,
  isDevEncryptionKey,
  parseEncryptionKey,
} from './secret-box.js';

describe('secret box', () => {
  const box = createSecretBox(DEV_DATA_ENCRYPTION_KEY);

  it('round-trips, with a fresh IV each time', () => {
    const a = box.seal('private key', 'row:1');
    const b = box.seal('private key', 'row:1');
    expect(a).not.toBe(b);
    expect(a.startsWith('v1.')).toBe(true);
    expect(box.open(a, 'row:1')).toBe('private key');
  });

  it('refuses another row’s context, a tampered value and another key', () => {
    const sealed = box.seal('private key', 'row:1');
    expect(() => box.open(sealed, 'row:2')).toThrow();
    const parts = sealed.split('.');
    const flipped = parts[3]!.startsWith('A') ? `B${parts[3]!.slice(1)}` : `A${parts[3]!.slice(1)}`;
    expect(() => box.open([...parts.slice(0, 3), flipped].join('.'), 'row:1')).toThrow();
    const other = createSecretBox(Buffer.alloc(32, 9).toString('base64'));
    expect(() => other.open(sealed, 'row:1')).toThrow();
  });

  it('refuses a truncated authentication tag', () => {
    const box = createSecretBox(DEV_DATA_ENCRYPTION_KEY);
    const [v, iv, tag, ct] = box.seal('secret', 'ctx').split('.');
    const short = Buffer.from(tag!, 'base64url').subarray(0, 4).toString('base64url');
    expect(() => box.open([v, iv, short, ct].join('.'), 'ctx')).toThrow();
  });

  it('recognises the development key however it is spaced', () => {
    const spaced = `${DEV_DATA_ENCRYPTION_KEY.slice(0, 10)}\n${DEV_DATA_ENCRYPTION_KEY.slice(10)}`;
    expect(isDevEncryptionKey(spaced)).toBe(true);
    expect(isDevEncryptionKey(randomBytes(32).toString('base64'))).toBe(false);
  });

  it('accepts only 32-byte base64 keys', () => {
    expect(parseEncryptionKey(Buffer.alloc(16).toString('base64'))).toBeNull();
    expect(parseEncryptionKey('not base64!')).toBeNull();
    expect(() => createSecretBox('short')).toThrow(/DATA_ENCRYPTION_KEY/);
  });
});

describe('DKIM keys', () => {
  it('generates a 2048-bit key pair whose public half is the record value', async () => {
    const key = await generateDkimKey();
    expect(key.selector).toMatch(/^mailora-[0-9a-f]{8}$/);
    const priv = createPrivateKey(key.privateKeyPem);
    expect(priv.asymmetricKeyDetails?.modulusLength).toBe(2048);
    const derived = createPublicKey(priv)
      .export({ type: 'spki', format: 'der' })
      .toString('base64');
    expect(derived).toBe(key.publicKey);
    expect(pemBody(key.privateKeyPem)).not.toMatch(/-|\s/);
  });
});
