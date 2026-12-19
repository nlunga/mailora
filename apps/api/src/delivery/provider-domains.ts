/**
 * Registering sending domains with the delivery provider (ADR-0011).
 *
 * - SMTP relay: nothing to register; Mailora signs each message with the
 *   domain's DKIM key (`not_applicable`).
 * - Amazon SES: SES only sends from verified identities. The domain is
 *   registered with "bring your own DKIM" using the same key and selector
 *   the customer published, so one DNS record verifies both and SES signs.
 *   An identity Mailora did not create with this key is never changed.
 */
import { createPrivateKey } from 'node:crypto';
import type { DomainCheckDetail, ProviderDomainStatus } from '@mailora/shared';
import { pemBody } from './dkim.js';

export interface ProviderDomainResult {
  status: ProviderDomainStatus;
  detail: DomainCheckDetail | null;
}

export interface ProviderDomains {
  sync(domain: {
    domain: string;
    selector: string;
    privateKeyPem: string;
  }): Promise<ProviderDomainResult>;
  remove(domain: { domain: string; selector: string }): Promise<void>;
}

export const relayProviderDomains: ProviderDomains = {
  sync: async () => ({ status: 'not_applicable', detail: null }),
  remove: async () => {},
};

/** The SES v2 calls used (a narrow interface, so tests can stand in for SES). */
export interface SesIdentityApi {
  getEmailIdentity(domain: string): Promise<SesIdentity | null>;
  createEmailIdentity(input: {
    domain: string;
    selector: string;
    privateKeyBase64: string;
    configurationSet?: string;
  }): Promise<SesIdentity>;
  deleteEmailIdentity(domain: string): Promise<void>;
  /** Submit the key again: SES stops retrying a BYODKIM identity once it has FAILED. */
  putDkimSigningAttributes(input: {
    domain: string;
    selector: string;
    privateKeyBase64: string;
  }): Promise<void>;
}

export interface SesIdentity {
  verifiedForSending: boolean;
  /** SES DKIM status: SUCCESS, PENDING, FAILED, TEMPORARY_FAILURE or NOT_STARTED. */
  dkimStatus: string | null;
  /** `EXTERNAL` for bring-your-own DKIM. */
  signingOrigin: string | null;
  /** Selectors (BYODKIM) or tokens (Easy DKIM). */
  tokens: string[];
}

const ownedBy = (identity: SesIdentity, selector: string) =>
  identity.signingOrigin === 'EXTERNAL' && identity.tokens.includes(selector);

function fromIdentity(identity: SesIdentity): ProviderDomainResult {
  if (identity.verifiedForSending && identity.dkimStatus === 'SUCCESS') {
    return { status: 'verified', detail: null };
  }
  if (identity.dkimStatus === 'FAILED') return { status: 'failed', detail: 'provider_dkim_failed' };
  return { status: 'pending', detail: null };
}

/** SES wants the PKCS#1 key's base64 body. */
function sesPrivateKey(pem: string): string {
  const pkcs1 = createPrivateKey(pem).export({ type: 'pkcs1', format: 'pem' }).toString();
  return pemBody(pkcs1);
}

const REFUSED = new Set([
  'AccessDeniedException',
  'UnrecognizedClientException',
  'InvalidClientTokenId',
  'BadRequestException',
  'LimitExceededException',
  'AccountSuspendedException',
]);

export function createSesProviderDomains(
  api: SesIdentityApi,
  options: { configurationSet?: string } = {},
): ProviderDomains {
  return {
    async sync(domain) {
      try {
        let identity = await api.getEmailIdentity(domain.domain);
        if (!identity) {
          identity = await api.createEmailIdentity({
            domain: domain.domain,
            selector: domain.selector,
            privateKeyBase64: sesPrivateKey(domain.privateKeyPem),
            configurationSet: options.configurationSet,
          });
        } else if (!ownedBy(identity, domain.selector)) {
          // Registered by someone else (another organisation, or by hand):
          // taking it over would change how their mail is signed.
          return { status: 'failed', detail: 'domain_in_use' };
        } else if (identity.dkimStatus === 'FAILED') {
          // SES gave up looking (it stops after 72 hours). Our own check has just
          // found the record, so ask SES to look again with the same key.
          await api.putDkimSigningAttributes({
            domain: domain.domain,
            selector: domain.selector,
            privateKeyBase64: sesPrivateKey(domain.privateKeyPem),
          });
          return { status: 'pending', detail: null };
        }
        return fromIdentity(identity);
      } catch (err) {
        const name = (err as { name?: string }).name ?? '';
        if (name === 'AlreadyExistsException') return { status: 'failed', detail: 'domain_in_use' };
        if (REFUSED.has(name)) return { status: 'failed', detail: 'provider_refused' };
        // Throttling, timeouts, outages: try again at the next check.
        return { status: 'pending', detail: 'provider_error' };
      }
    },
    async remove(domain) {
      const identity = await api.getEmailIdentity(domain.domain);
      if (identity && ownedBy(identity, domain.selector)) {
        await api.deleteEmailIdentity(domain.domain);
      }
    },
  };
}

/** The real SES v2 client behind `SesIdentityApi` (loaded only when SES is configured). */
export async function createSesIdentityApi(region: string): Promise<SesIdentityApi> {
  const sdk = await import('@aws-sdk/client-sesv2');
  const client = new sdk.SESv2Client({
    region,
    maxAttempts: 2,
    requestHandler: { connectionTimeout: 5_000, requestTimeout: 15_000 },
  });
  const toIdentity = (r: {
    VerifiedForSendingStatus?: boolean;
    DkimAttributes?: { Status?: string; SigningAttributesOrigin?: string; Tokens?: string[] };
  }): SesIdentity => ({
    verifiedForSending: r.VerifiedForSendingStatus === true,
    dkimStatus: r.DkimAttributes?.Status ?? null,
    signingOrigin: r.DkimAttributes?.SigningAttributesOrigin ?? null,
    tokens: r.DkimAttributes?.Tokens ?? [],
  });
  return {
    async getEmailIdentity(domain) {
      try {
        return toIdentity(
          await client.send(new sdk.GetEmailIdentityCommand({ EmailIdentity: domain })),
        );
      } catch (err) {
        if ((err as { name?: string }).name === 'NotFoundException') return null;
        throw err;
      }
    },
    async createEmailIdentity(input) {
      const created = await client.send(
        new sdk.CreateEmailIdentityCommand({
          EmailIdentity: input.domain,
          DkimSigningAttributes: {
            DomainSigningSelector: input.selector,
            DomainSigningPrivateKey: input.privateKeyBase64,
          },
          ConfigurationSetName: input.configurationSet,
        }),
      );
      return {
        verifiedForSending: created.VerifiedForSendingStatus === true,
        dkimStatus: created.DkimAttributes?.Status ?? null,
        signingOrigin: created.DkimAttributes?.SigningAttributesOrigin ?? 'EXTERNAL',
        tokens: created.DkimAttributes?.Tokens ?? [input.selector],
      };
    },
    async deleteEmailIdentity(domain) {
      await client.send(new sdk.DeleteEmailIdentityCommand({ EmailIdentity: domain }));
    },
    async putDkimSigningAttributes(input) {
      await client.send(
        new sdk.PutEmailIdentityDkimSigningAttributesCommand({
          EmailIdentity: input.domain,
          SigningAttributesOrigin: 'EXTERNAL',
          SigningAttributes: {
            DomainSigningSelector: input.selector,
            DomainSigningPrivateKey: input.privateKeyBase64,
          },
        }),
      );
    },
  };
}
