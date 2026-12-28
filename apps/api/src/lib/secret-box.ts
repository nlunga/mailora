/**
 * Encryption of secrets stored in the database (DKIM private keys, webhook
 * secrets, saved card authorizations).
 *
 * AES-256-GCM under `DATA_ENCRYPTION_KEY` (32 random bytes, base64). Each
 * value is bound to its context (for example the organisation and row id) as
 * additional authenticated data, so a ciphertext copied to another row does
 * not decrypt.
 *
 * Formats (base64url parts):
 * - `v2.<key id>.<iv>.<tag>.<ciphertext>`: written during a rotation. The key
 *   id is an HMAC under the key and the installation's origin, so it reveals
 *   nothing about the key, and two installations sharing a key get different
 *   ids (AUD-579). A value with an id not recognised (the origin changed) is
 *   opened by trying each key, like v1.
 * - `v1.<iv>.<tag>.<ciphertext>`: written before key rotation (ADR-0034);
 *   opened by trying each configured key.
 *
 * Rotation (ADR-0034): the new key becomes `DATA_ENCRYPTION_KEY` and the old
 * one moves to `DATA_ENCRYPTION_KEY_PREVIOUS`. Previous keys only open; the
 * worker's `maintenance.reseal` job seals every value again under the
 * current key, after which the previous key can be removed.
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

/** Development and test only: both processes refuse it in production. */
export const DEV_DATA_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');

export interface SecretBox {
  seal(plaintext: string, context: string): string;
  open(sealed: string, context: string): string;
  /** The prefix of every value sealed under the current key (`v2.<key id>.`). */
  readonly currentPrefix: string;
  /** Whether a configured previous key could still be needed (some keys to retire). */
  readonly hasPreviousKeys: boolean;
}

export function parseEncryptionKey(value: string): Buffer | null {
  const key = Buffer.from(value, 'base64');
  return key.length === 32 && key.toString('base64') === value.replace(/\s/g, '') ? key : null;
}

/** Whether a configured key is the development key (however it is spaced). */
export function isDevEncryptionKey(value: string): boolean {
  const key = parseEncryptionKey(value);
  return key !== null && key.equals(Buffer.from(DEV_DATA_ENCRYPTION_KEY, 'base64'));
}

/**
 * A key's public id: 8 base64url characters of an HMAC under it, over a label
 * and the installation's scope (its origin), so dumps of two installations
 * that share a key do not show it.
 */
export function keyIdOf(key: Buffer, scope = ''): string {
  return createHmac('sha256', key)
    .update(`mailora data key id v1\u0000${scope}`)
    .digest()
    .subarray(0, 6)
    .toString('base64url');
}

/**
 * @param keyBase64 the current key: seals, and opens what it sealed.
 * @param previousBase64 retired keys, kept only to open older values.
 * @param scope the installation (its origin), part of every key id.
 */
export function createSecretBox(
  keyBase64: string,
  previousBase64: readonly string[] = [],
  scope = '',
): SecretBox {
  const key = parseEncryptionKey(keyBase64);
  if (!key) throw new Error('DATA_ENCRYPTION_KEY must be 32 bytes, base64-encoded');
  const previous = previousBase64.map((value) => {
    const k = parseEncryptionKey(value);
    if (!k) throw new Error('DATA_ENCRYPTION_KEY_PREVIOUS must hold 32-byte base64 keys');
    return k;
  });
  const currentId = keyIdOf(key, scope);
  const byId = new Map<string, Buffer>();
  for (const k of [...previous].reverse()) byId.set(keyIdOf(k, scope), k);
  byId.set(currentId, key);
  const all = [key, ...previous.filter((k) => !k.equals(key))];

  const decrypt = (k: Buffer, iv: string, tag: string, ciphertext: string, context: string) => {
    const ivBytes = Buffer.from(iv, 'base64url');
    const tagBytes = Buffer.from(tag, 'base64url');
    // Full-length IV and tag only: a truncated tag would weaken the check.
    if (ivBytes.length !== 12 || tagBytes.length !== 16) {
      throw new Error('Unrecognised sealed value');
    }
    const decipher = createDecipheriv('aes-256-gcm', k, ivBytes, { authTagLength: 16 });
    decipher.setAAD(Buffer.from(context, 'utf8'));
    decipher.setAuthTag(tagBytes);
    return Buffer.concat([
      decipher.update(Buffer.from(ciphertext, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  };

  const rotating = all.length > 1;
  return {
    currentPrefix: `v2.${currentId}.`,
    hasPreviousKeys: rotating,
    seal(plaintext, context) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(context, 'utf8'));
      const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      // Outside a rotation, the v1 format, which the release before ADR-0034
      // reads: a rollback stays possible. During one, the key id says which
      // values the reseal job has still to do.
      const head = rotating ? ['v2', currentId] : ['v1'];
      return [...head, iv, tag, ciphertext]
        .map((p) => (typeof p === 'string' ? p : p.toString('base64url')))
        .join('.');
    },
    open(sealed, context) {
      const parts = sealed.split('.');
      // Each key in turn; a wrong key fails the tag check.
      const tryEach = (iv: string, tag: string, ciphertext: string) => {
        for (const k of all) {
          try {
            return decrypt(k, iv, tag, ciphertext, context);
          } catch {
            // the next key
          }
        }
        throw new Error('Sealed with a key that is not configured');
      };
      if (parts[0] === 'v2' && parts.length === 5) {
        const [, id, iv, tag, ciphertext] = parts;
        const k = byId.get(id!);
        // A recognised id opens with its own key only. An id not recognised
        // was written under another scope (the origin changed): try each key.
        if (k) return decrypt(k, iv!, tag!, ciphertext!, context);
        return tryEach(iv!, tag!, ciphertext!);
      }
      if (parts[0] === 'v1' && parts.length === 4) {
        const [, iv, tag, ciphertext] = parts;
        return tryEach(iv!, tag!, ciphertext!);
      }
      throw new Error('Unrecognised sealed value');
    },
  };
}

/** The box both processes build from their settings. */
export function secretBoxFromConfig(config: {
  DATA_ENCRYPTION_KEY: string;
  DATA_ENCRYPTION_KEY_PREVIOUS?: readonly string[];
  APP_ORIGIN: string;
}): SecretBox {
  return createSecretBox(
    config.DATA_ENCRYPTION_KEY,
    config.DATA_ENCRYPTION_KEY_PREVIOUS ?? [],
    new URL(config.APP_ORIGIN).origin,
  );
}
