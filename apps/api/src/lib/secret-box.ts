/**
 * Encryption of secrets stored in the database (DKIM private keys, slice 14).
 *
 * AES-256-GCM under `DATA_ENCRYPTION_KEY` (32 random bytes, base64). Each
 * value is bound to its context (for example the organisation and row id) as
 * additional authenticated data, so a ciphertext copied to another row does
 * not decrypt. Format: `v1.<iv>.<tag>.<ciphertext>`, base64url parts.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/** Development and test only: both processes refuse it in production. */
export const DEV_DATA_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');

export interface SecretBox {
  seal(plaintext: string, context: string): string;
  open(sealed: string, context: string): string;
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

export function createSecretBox(keyBase64: string): SecretBox {
  const key = parseEncryptionKey(keyBase64);
  if (!key) throw new Error('DATA_ENCRYPTION_KEY must be 32 bytes, base64-encoded');
  return {
    seal(plaintext, context) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(context, 'utf8'));
      const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return ['v1', iv, tag, ciphertext]
        .map((p) => (typeof p === 'string' ? p : p.toString('base64url')))
        .join('.');
    },
    open(sealed, context) {
      const [version, iv, tag, ciphertext] = sealed.split('.');
      if (version !== 'v1' || !iv || !tag || ciphertext === undefined) {
        throw new Error('Unrecognised sealed value');
      }
      const ivBytes = Buffer.from(iv, 'base64url');
      const tagBytes = Buffer.from(tag, 'base64url');
      // Full-length IV and tag only: a truncated tag would weaken the check.
      if (ivBytes.length !== 12 || tagBytes.length !== 16) {
        throw new Error('Unrecognised sealed value');
      }
      const decipher = createDecipheriv('aes-256-gcm', key, ivBytes, { authTagLength: 16 });
      decipher.setAAD(Buffer.from(context, 'utf8'));
      decipher.setAuthTag(tagBytes);
      return Buffer.concat([
        decipher.update(Buffer.from(ciphertext, 'base64url')),
        decipher.final(),
      ]).toString('utf8');
    },
  };
}
