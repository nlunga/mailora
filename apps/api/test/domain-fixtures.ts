/** Sending domain fixtures (ADR-0011) for API and worker tests. */
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { dkimKeyContext, generateDkimKey, type DkimKey } from '../src/delivery/dkim.js';
import type { TxtResolver } from '../src/delivery/dns-check.js';
import { relayProviderDomains } from '../src/delivery/provider-domains.js';
import { DEV_DATA_ENCRYPTION_KEY, createSecretBox } from '../src/lib/secret-box.js';

export const testSecretBox = createSecretBox(DEV_DATA_ENCRYPTION_KEY);

/** One key pair for the whole run: generating one takes a few hundred milliseconds. */
let sharedKey: Promise<DkimKey> | null = null;
export const testDkimKey = () => (sharedKey ??= generateDkimKey());

/** DNS with nothing in it, for workers whose tests do not look anything up. */
export const emptyDns: TxtResolver = {
  resolveTxt: async () => {
    throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
  },
};

/** The `domains` option of `startWorker` for tests that do not exercise domains. */
export const testWorkerDomains = {
  policy: 'require' as const,
  secretBox: testSecretBox,
  resolver: emptyDns,
  providerDomains: relayProviderDomains,
};

/**
 * A sending domain that is already verified and ready, written directly (the
 * DNS and provider checks are tested on their own).
 */
export async function insertReadyDomain(
  owner: pg.Pool,
  organisationId: string,
  domain: string,
): Promise<{ id: string; key: DkimKey }> {
  const key = await testDkimKey();
  const id = randomUUID();
  await owner.query(
    `insert into sending_domains (id, organisation_id, domain, dkim_selector, dkim_public_key,
       dkim_private_key_enc, dkim_status, spf_status, dmarc_status, provider_status,
       verified_at, last_checked_at)
     values ($1, $2, $3, $4, $5, $6, 'verified', 'ok', 'none', 'not_applicable', now(), now())`,
    [
      id,
      organisationId,
      domain,
      key.selector,
      key.publicKey,
      testSecretBox.seal(key.privateKeyPem, dkimKeyContext(organisationId, id)),
    ],
  );
  return { id, key };
}
