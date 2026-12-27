/**
 * Registering sending domains with the delivery provider (ADR-0011).
 *
 * - SMTP relay: nothing to register; Mailora signs each message with the
 *   domain's DKIM key (`not_applicable`).
 * - Amazon SES: SES only sends from verified identities. The domain is
 *   registered with "bring your own DKIM" using the same key and selector
 *   the customer published, so one DNS record verifies both and SES signs.
 *   An identity Mailora did not create with this key is never changed.
 *   Its MAIL FROM domain is set to `bounce.<domain>` (ADR-0032), falling back
 *   to SES's own while the records are missing, so sending never depends on it.
 *   A key rotation (ADR-0035) gives SES the new selector and key once the
 *   customer's new record is found; an identity under any of the domain's
 *   selectors (current, next, previous) is Mailora's, so a switch SES took but
 *   the database did not record never makes the domain look taken.
 */
import { createPrivateKey } from 'node:crypto';
import {
  mailFromDomainFor,
  type DomainCheckDetail,
  type MailFromStatus,
  type ProviderDomainStatus,
} from '@mailora/shared';
import { pemBody } from './dkim.js';

export interface ProviderDomainResult {
  status: ProviderDomainStatus;
  detail: DomainCheckDetail | null;
  /**
   * The custom MAIL FROM domain (ADR-0032): null when the provider uses none,
   * absent when it could not be learnt this time (keep what is stored).
   */
  mailFrom?: { domain: string; mx: string; status: MailFromStatus } | null;
  /** The provider error's name when setting or reading MAIL FROM failed (for the log). */
  mailFromError?: string;
}

export interface ProviderDomains {
  sync(domain: {
    domain: string;
    selector: string;
    privateKeyPem: string;
    /** The domain's other selectors (a rotation's next or previous, ADR-0035). */
    otherSelectors?: readonly string[];
    /** When the key was last rotated: SES may take a while to confirm the new one. */
    rotatedAt?: Date | null;
  }): Promise<ProviderDomainResult>;
  /**
   * Switch the provider to the next key (ADR-0035). `not_registered`: the
   * provider has no identity yet (the next sync registers the new key);
   * `not_owned`: not Mailora's to change.
   */
  rotate(domain: {
    domain: string;
    selector: string;
    privateKeyPem: string;
    otherSelectors: readonly string[];
  }): Promise<'rotated' | 'not_registered' | 'not_owned'>;
  remove(domain: {
    domain: string;
    selector: string;
    otherSelectors?: readonly string[];
  }): Promise<void>;
}

/** SES keeps looking for a DKIM record for up to 72 hours. */
export const ROTATION_GRACE_MS = 72 * 3600_000;

export const relayProviderDomains: ProviderDomains = {
  sync: async () => ({ status: 'not_applicable', detail: null, mailFrom: null }),
  // Mailora signs each message itself: the switch is the database's alone.
  rotate: async () => 'rotated',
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
  /** Set the MAIL FROM domain; SES looks for its records again when it is set. */
  putMailFromAttributes(input: { domain: string; mailFromDomain: string }): Promise<void>;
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
  mailFromDomain: string | null;
  /** SES MAIL FROM status: PENDING, SUCCESS, FAILED or TEMPORARY_FAILURE. */
  mailFromStatus: string | null;
  /** USE_DEFAULT_VALUE or REJECT_MESSAGE. */
  mailFromBehavior: string | null;
}

const ownedBy = (identity: SesIdentity, selectors: readonly string[]) =>
  identity.signingOrigin === 'EXTERNAL' && selectors.some((s) => identity.tokens.includes(s));

function fromIdentity(
  identity: SesIdentity,
  selector: string,
  rotatedAt: Date | null | undefined,
): ProviderDomainResult {
  if (identity.verifiedForSending && identity.dkimStatus === 'SUCCESS') {
    return { status: 'verified', detail: null };
  }
  // Just after a rotation SES may look for the new record again (AWS does not
  // say). It is already published and found by Mailora, and SES still sends
  // for the identity: keep the domain in service while SES confirms it.
  if (
    identity.verifiedForSending &&
    identity.dkimStatus === 'PENDING' &&
    identity.tokens.includes(selector) &&
    rotatedAt &&
    Date.now() - rotatedAt.getTime() < ROTATION_GRACE_MS
  ) {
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

/** The MAIL FROM domain's state, setting it first if SES has another (or none). */
async function syncMailFrom(
  api: SesIdentityApi,
  domain: string,
  identity: SesIdentity,
  region: string,
): Promise<ProviderDomainResult['mailFrom']> {
  const mailFromDomain = mailFromDomainFor(domain);
  // Too long for DNS with the label in front: no MAIL FROM, sending unaffected.
  if (!mailFromDomain) return null;
  const mx = `feedback-smtp.${region}.amazonses.com`;
  // Set when missing or different; set again once SES has given up looking
  // (FAILED), as for DKIM, so publishing the records later still works; and
  // when someone set SES to refuse mail while the MX is missing, which would
  // make sending depend on it.
  if (
    identity.mailFromDomain !== mailFromDomain ||
    identity.mailFromStatus === 'FAILED' ||
    (identity.mailFromBehavior !== null && identity.mailFromBehavior !== 'USE_DEFAULT_VALUE')
  ) {
    await api.putMailFromAttributes({ domain, mailFromDomain });
    return { domain: mailFromDomain, mx, status: 'pending' };
  }
  const status: MailFromStatus = identity.mailFromStatus === 'SUCCESS' ? 'verified' : 'pending';
  return { domain: mailFromDomain, mx, status };
}

export function createSesProviderDomains(
  api: SesIdentityApi,
  options: { configurationSet?: string; region?: string } = {},
): ProviderDomains {
  return {
    async sync(domain) {
      let mailFrom: ProviderDomainResult['mailFrom'];
      try {
        let identity = await api.getEmailIdentity(domain.domain);
        if (!identity) {
          identity = await api.createEmailIdentity({
            domain: domain.domain,
            selector: domain.selector,
            privateKeyBase64: sesPrivateKey(domain.privateKeyPem),
            configurationSet: options.configurationSet,
          });
        } else if (!ownedBy(identity, [domain.selector, ...(domain.otherSelectors ?? [])])) {
          // Registered by someone else (another organisation, or by hand):
          // taking it over would change how their mail is signed.
          // Its MAIL FROM is not Mailora's either: show no records for it.
          return { status: 'failed', detail: 'domain_in_use', mailFrom: null };
        }
        // MAIL FROM never decides whether the domain can send: an SES error
        // setting or reading it leaves the stored state as it was, and only
        // its name is reported, for the worker's log.
        let mailFromError: string | undefined;
        if (options.region) {
          mailFrom = await syncMailFrom(api, domain.domain, identity, options.region).catch(
            (err: unknown) => {
              mailFromError = String((err as { name?: unknown }).name ?? 'Error').slice(0, 64);
              return undefined;
            },
          );
        }
        const extra = mailFromError ? { mailFrom, mailFromError } : { mailFrom };
        if (!identity.tokens.includes(domain.selector)) {
          // Still under another of the domain's selectors (a rotation's switch
          // not yet made at SES, or made by a release rolled back): give SES
          // the key the domain signs with now.
          await api.putDkimSigningAttributes({
            domain: domain.domain,
            selector: domain.selector,
            privateKeyBase64: sesPrivateKey(domain.privateKeyPem),
          });
          return { status: 'pending', detail: null, ...extra };
        }
        if (identity.dkimStatus === 'FAILED') {
          // SES gave up looking (it stops after 72 hours). Our own check has just
          // found the record, so ask SES to look again with the same key.
          await api.putDkimSigningAttributes({
            domain: domain.domain,
            selector: domain.selector,
            privateKeyBase64: sesPrivateKey(domain.privateKeyPem),
          });
          return { status: 'pending', detail: null, ...extra };
        }
        return { ...fromIdentity(identity, domain.selector, domain.rotatedAt), ...extra };
      } catch (err) {
        const name = (err as { name?: string }).name ?? '';
        if (name === 'AlreadyExistsException') {
          return { status: 'failed', detail: 'domain_in_use', mailFrom: null };
        }
        if (REFUSED.has(name)) return { status: 'failed', detail: 'provider_refused', mailFrom };
        // Throttling, timeouts, outages: try again at the next check.
        return { status: 'pending', detail: 'provider_error', mailFrom };
      }
    },
    async rotate(domain) {
      const identity = await api.getEmailIdentity(domain.domain);
      if (!identity) return 'not_registered';
      if (!ownedBy(identity, [domain.selector, ...domain.otherSelectors])) return 'not_owned';
      // Already switched (a run that stopped before recording it): nothing to send.
      if (identity.tokens.includes(domain.selector)) return 'rotated';
      await api.putDkimSigningAttributes({
        domain: domain.domain,
        selector: domain.selector,
        privateKeyBase64: sesPrivateKey(domain.privateKeyPem),
      });
      return 'rotated';
    },
    async remove(domain) {
      const identity = await api.getEmailIdentity(domain.domain);
      if (identity && ownedBy(identity, [domain.selector, ...(domain.otherSelectors ?? [])])) {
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
    MailFromAttributes?: {
      MailFromDomain?: string;
      MailFromDomainStatus?: string;
      BehaviorOnMxFailure?: string;
    };
  }): SesIdentity => ({
    verifiedForSending: r.VerifiedForSendingStatus === true,
    dkimStatus: r.DkimAttributes?.Status ?? null,
    signingOrigin: r.DkimAttributes?.SigningAttributesOrigin ?? null,
    tokens: r.DkimAttributes?.Tokens ?? [],
    mailFromDomain: r.MailFromAttributes?.MailFromDomain || null,
    mailFromStatus: r.MailFromAttributes?.MailFromDomainStatus ?? null,
    mailFromBehavior: r.MailFromAttributes?.BehaviorOnMxFailure ?? null,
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
        mailFromDomain: null,
        mailFromStatus: null,
        mailFromBehavior: null,
      };
    },
    async deleteEmailIdentity(domain) {
      await client.send(new sdk.DeleteEmailIdentityCommand({ EmailIdentity: domain }));
    },
    async putMailFromAttributes(input) {
      await client.send(
        new sdk.PutEmailIdentityMailFromAttributesCommand({
          EmailIdentity: input.domain,
          MailFromDomain: input.mailFromDomain,
          // Missing records must never stop the domain sending.
          BehaviorOnMxFailure: 'USE_DEFAULT_VALUE',
        }),
      );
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
