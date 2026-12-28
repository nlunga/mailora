import {
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  createPublicKey,
  randomBytes,
} from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { generateDkimKey, pemBody } from '../delivery/dkim.js';
import {
  DEV_DATA_ENCRYPTION_KEY,
  createSecretBox,
  isDevEncryptionKey,
  keyIdOf,
  parseEncryptionKey,
  secretBoxFromConfig,
} from './secret-box.js';

describe('secret box', () => {
  const box = createSecretBox(DEV_DATA_ENCRYPTION_KEY);

  it('round-trips, with a fresh IV each time', () => {
    const a = box.seal('private key', 'row:1');
    const b = box.seal('private key', 'row:1');
    expect(a).not.toBe(b);
    expect(box.currentPrefix).toMatch(/^v2\.[A-Za-z0-9_-]{8}\.$/);
    expect(box.open(a, 'row:1')).toBe('private key');
  });

  it('writes the v1 format outside a rotation, which the release before ADR-0034 reads', () => {
    const sealed = box.seal('private key', 'row:1');
    // The previous release's parser, verbatim in effect: v1 and four parts.
    const [version, iv, tag, ct] = sealed.split('.');
    expect(version).toBe('v1');
    expect(sealed.split('.')).toHaveLength(4);
    const decipher = createDecipheriv(
      'aes-256-gcm',
      Buffer.from(DEV_DATA_ENCRYPTION_KEY, 'base64'),
      Buffer.from(iv!, 'base64url'),
    );
    decipher.setAAD(Buffer.from('row:1'));
    decipher.setAuthTag(Buffer.from(tag!, 'base64url'));
    const plain = Buffer.concat([decipher.update(Buffer.from(ct!, 'base64url')), decipher.final()]);
    expect(plain.toString()).toBe('private key');
    // During a rotation, v2 under the current key's id.
    const rotating = createSecretBox(DEV_DATA_ENCRYPTION_KEY, [
      Buffer.alloc(32, 9).toString('base64'),
    ]);
    expect(rotating.seal('x', 'row:1').startsWith(rotating.currentPrefix)).toBe(true);
  });

  it('refuses another row’s context, a tampered value and another key', () => {
    const sealed = box.seal('private key', 'row:1');
    expect(() => box.open(sealed, 'row:2')).toThrow();
    const parts = sealed.split('.');
    const flipped = parts[3]!.startsWith('A') ? `B${parts[3]!.slice(1)}` : `A${parts[3]!.slice(1)}`;
    expect(() => box.open([...parts.slice(0, 3), flipped].join('.'), 'row:1')).toThrow();
    const rotating = createSecretBox(DEV_DATA_ENCRYPTION_KEY, [
      Buffer.alloc(32, 9).toString('base64'),
    ]);
    const v2 = rotating.seal('private key', 'row:1').split('.');
    const flipped2 = v2[4]!.startsWith('A') ? `B${v2[4]!.slice(1)}` : `A${v2[4]!.slice(1)}`;
    expect(() => rotating.open([...v2.slice(0, 4), flipped2].join('.'), 'row:1')).toThrow();
    const other = createSecretBox(Buffer.alloc(32, 9).toString('base64'));
    expect(() => other.open(sealed, 'row:1')).toThrow();
  });

  it('refuses a truncated authentication tag', () => {
    const box = createSecretBox(DEV_DATA_ENCRYPTION_KEY);
    const [v, iv, tag, ct] = box.seal('secret', 'ctx').split('.');
    const short = Buffer.from(tag!, 'base64url').subarray(0, 4).toString('base64url');
    expect(() => box.open([v, iv, short, ct].join('.'), 'ctx')).toThrow();
    const rotating = createSecretBox(DEV_DATA_ENCRYPTION_KEY, [
      Buffer.alloc(32, 9).toString('base64'),
    ]);
    const [v2, id, iv2, tag2, ct2] = rotating.seal('secret', 'ctx').split('.');
    const short2 = Buffer.from(tag2!, 'base64url').subarray(0, 4).toString('base64url');
    expect(() => rotating.open([v2, id, iv2, short2, ct2].join('.'), 'ctx')).toThrow();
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

describe('secret box key rotation (ADR-0034)', () => {
  const OLD = DEV_DATA_ENCRYPTION_KEY;
  const NEW = randomBytes(32).toString('base64');
  const OLDER = randomBytes(32).toString('base64');

  /** A value as written before key ids (v1). */
  function sealV1(keyBase64: string, plaintext: string, context: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', Buffer.from(keyBase64, 'base64'), iv);
    cipher.setAAD(Buffer.from(context));
    const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return ['v1', iv, cipher.getAuthTag(), ct]
      .map((p) => (typeof p === 'string' ? p : p.toString('base64url')))
      .join('.');
  }

  it('names the key by an id that reveals nothing, the same for the same key', () => {
    expect(keyIdOf(Buffer.from(OLD, 'base64'))).toBe(keyIdOf(Buffer.from(OLD, 'base64')));
    expect(keyIdOf(Buffer.from(OLD, 'base64'))).not.toBe(keyIdOf(Buffer.from(NEW, 'base64')));
    expect(keyIdOf(Buffer.from(OLD, 'base64'))).toHaveLength(8);
    expect(createSecretBox(NEW, [OLD]).currentPrefix).toBe(createSecretBox(NEW).currentPrefix);
  });

  it('opens values sealed under previous keys, v1 or v2, and seals only under the current one', () => {
    const before = createSecretBox(OLD, [OLDER]).seal('secret', 'ctx');
    const legacy = sealV1(OLDER, 'legacy', 'ctx');
    const box = createSecretBox(NEW, [OLD, OLDER]);
    expect(box.hasPreviousKeys).toBe(true);
    expect(box.open(before, 'ctx')).toBe('secret');
    expect(box.open(legacy, 'ctx')).toBe('legacy');
    expect(box.open(sealV1(NEW, 'v1 under the new key', 'ctx'), 'ctx')).toBe(
      'v1 under the new key',
    );
    const after = box.seal('secret', 'ctx');
    expect(after.startsWith(box.currentPrefix)).toBe(true);
    expect(createSecretBox(NEW).open(after, 'ctx')).toBe('secret');
    // A previous key is no help for another row's context.
    expect(() => box.open(legacy, 'other')).toThrow();
  });

  it('refuses a value whose key is no longer configured, naming no key', () => {
    const before = createSecretBox(OLD, [OLDER]).seal('secret', 'ctx');
    expect(before.startsWith('v2.')).toBe(true);
    const box = createSecretBox(NEW);
    expect(box.hasPreviousKeys).toBe(false);
    expect(() => box.open(before, 'ctx')).toThrow('Sealed with a key that is not configured');
    expect(() => box.open(sealV1(OLD, 'x', 'ctx'), 'ctx')).toThrow();
    // A forged key id does not make another key try.
    const [, , iv, tag, ct] = before.split('.');
    const forged = ['v2', box.currentPrefix.split('.')[1], iv, tag, ct].join('.');
    expect(() => createSecretBox(NEW, [OLD]).open(forged, 'ctx')).toThrow();
  });

  it('gives the same key different ids in two installations, and opens a value from another scope (AUD-579)', () => {
    const one = createSecretBox(NEW, [OLD], 'https://one.example');
    const two = createSecretBox(NEW, [OLD], 'https://two.example');
    expect(one.currentPrefix).not.toBe(two.currentPrefix);
    expect(keyIdOf(Buffer.from(NEW, 'base64'), 'https://one.example')).toBe(
      one.currentPrefix.split('.')[1],
    );
    // The origin changed: an id not recognised is opened by trying each key,
    // and is not under the current prefix, so a rotation seals it again.
    const sealed = one.seal('secret', 'ctx');
    expect(two.open(sealed, 'ctx')).toBe('secret');
    expect(sealed.startsWith(two.currentPrefix)).toBe(false);
    // Under a key no longer configured it is still refused, naming no key.
    expect(() => createSecretBox(OLDER, [], 'https://two.example').open(sealed, 'ctx')).toThrow(
      'Sealed with a key that is not configured',
    );
    // A recognised id opens with its own key only.
    const [, , iv, tag, ct] = createSecretBox(OLD, [OLDER], 'https://one.example')
      .seal('x', 'ctx')
      .split('.');
    const forged = ['v2', one.currentPrefix.split('.')[1], iv, tag, ct].join('.');
    expect(() => one.open(forged, 'ctx')).toThrow();
  });

  it('builds the box from the settings, scoped to the origin', () => {
    const box = secretBoxFromConfig({
      DATA_ENCRYPTION_KEY: NEW,
      DATA_ENCRYPTION_KEY_PREVIOUS: [OLD],
      APP_ORIGIN: 'https://one.example/app',
    });
    expect(box.currentPrefix).toBe(
      createSecretBox(NEW, [OLD], 'https://one.example').currentPrefix,
    );
  });

  it('refuses malformed values and bad previous keys', () => {
    const box = createSecretBox(NEW, [OLD]);
    for (const bad of ['', 'v1', 'v1.a.b', 'v2.a.b.c', 'v3.a.b.c.d', 'v2.a.b.c.d.e']) {
      expect(() => box.open(bad, 'ctx')).toThrow();
    }
    // A valid value with anything added is not a valid value.
    const good = box.seal('secret', 'ctx');
    expect(() => box.open(`${good}.extra`, 'ctx')).toThrow();
    const legacy = sealV1(NEW, 'secret', 'ctx');
    expect(() => box.open(`${legacy}.extra`, 'ctx')).toThrow();
    expect(() => createSecretBox(NEW, ['short'])).toThrow(/DATA_ENCRYPTION_KEY_PREVIOUS/);
    // Listing the current key as previous is harmless: nothing to retire.
    expect(createSecretBox(NEW, [NEW]).hasPreviousKeys).toBe(false);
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
