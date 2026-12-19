/**
 * DKIM keys for sending domains (ADR-0011): 2048-bit RSA, one per domain,
 * under a selector unique to that domain row so a key can be replaced later
 * without breaking mail in flight.
 */
import { generateKeyPair, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';

const generate = promisify(generateKeyPair);

export interface DkimKey {
  selector: string;
  /** Base64 SubjectPublicKeyInfo: the record's `p=`. */
  publicKey: string;
  /** PKCS#8 PEM. */
  privateKeyPem: string;
}

/** Off the event loop (libuv thread pool): about 50–300 ms of CPU. */
export async function generateDkimKey(): Promise<DkimKey> {
  const { publicKey, privateKey } = await generate('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return {
    selector: `mailora-${randomBytes(4).toString('hex')}`,
    publicKey: Buffer.from(publicKey).toString('base64'),
    privateKeyPem: privateKey,
  };
}

export const dkimRecordName = (selector: string, domain: string) =>
  `${selector}._domainkey.${domain}`;

export const dkimRecordValue = (publicKey: string) => `v=DKIM1; k=rsa; p=${publicKey}`;

/** The base64 body of a PEM (what SES's bring-your-own-DKIM API takes). */
export function pemBody(pem: string): string {
  return pem.replace(/-----(BEGIN|END) [A-Z ]+-----/g, '').replace(/\s+/g, '');
}

/** Context binding a sealed private key to its row. */
export const dkimKeyContext = (organisationId: string, domainId: string) =>
  `sending_domain:${organisationId}:${domainId}`;
