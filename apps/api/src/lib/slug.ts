import { randomBytes } from 'node:crypto';

/** URL-safe slug from a display name plus a random suffix, e.g. `acme-ltd-k3x9q2`. */
export function makeSlug(name: string): string {
  const base = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  const suffix = randomBytes(6)
    .toString('base64url')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 6);
  return `${base || 'org'}-${suffix.padEnd(6, '0')}`;
}
