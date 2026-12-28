/**
 * Sending domain checks (ADR-0011): DNS records, then (once DKIM proves the
 * organisation controls the domain) the provider registration. Results are
 * statuses and codes; a passing domain becomes ready to send from.
 *
 * A DNS lookup that fails (timeout, server failure) keeps the last known
 * status rather than taking a working domain out of service.
 *
 * During a DKIM key rotation (ADR-0035) the next key's record is looked up
 * too; once it is found, the provider is given the new key and the domain
 * switches to it, before the usual checks run on the new key.
 */
import { and, eq, sql } from 'drizzle-orm';
import {
  isDomainReady,
  type DkimStatus,
  type DmarcStatus,
  type SpfStatus,
  type TrackingHostStatus,
} from '@mailora/shared';
import type { Database } from '../db/client.js';
import { sendingDomains } from '../db/schema/index.js';
import { withTenant } from '../db/tenant.js';
import { dkimKeyContext } from '../delivery/dkim.js';
import {
  checkDkim,
  checkDomainDns,
  checkMailFromSpf,
  type TxtResolver,
} from '../delivery/dns-check.js';
import type { ProviderDomainResult, ProviderDomains } from '../delivery/provider-domains.js';
import { checkTrackingHost, type TrackingHostDeps } from '../delivery/tracking-host.js';
import { recordAudit } from '../lib/audit.js';
import type { SecretBox } from '../lib/secret-box.js';
import type { DomainCheckJob, DomainRemoveJob } from './queue.js';

export interface DomainCheckDeps {
  db: Database;
  resolver: TxtResolver;
  providerDomains: ProviderDomains;
  secretBox: SecretBox;
  spfInclude?: string;
  /** Custom tracking domains (ADR-0037); left out by tests that do not use them. */
  tracking?: TrackingHostDeps;
}

export type DomainCheckOutcome =
  | { status: 'skipped'; reason: string }
  | {
      status: 'checked';
      ready: boolean;
      dkim: DkimStatus;
      spf: SpfStatus;
      dmarc: DmarcStatus;
      /** An SES error name from setting MAIL FROM (ADR-0032), for the log. */
      mailFromError?: string;
      /** The domain switched to its next DKIM key (ADR-0035). */
      rotated?: boolean;
      /** The custom tracking domain's status (ADR-0037), when one is set. */
      tracking?: TrackingHostStatus;
      /** Why a found next key was not switched to: a provider error's name, or `not_owned`. */
      rotationError?: string;
    };

const keep = <T extends string>(next: T, previous: T): T =>
  next === 'error' && previous !== 'unchecked' ? previous : next;

export async function handleDomainCheck(
  deps: DomainCheckDeps,
  job: DomainCheckJob,
): Promise<DomainCheckOutcome> {
  const ctx = { organisationId: job.organisationId, userId: null };
  const scope = and(
    eq(sendingDomains.organisationId, job.organisationId),
    eq(sendingDomains.id, job.domainId),
  );
  const read = () =>
    withTenant(deps.db, ctx, (tx) => tx.select().from(sendingDomains).where(scope));
  const [first] = await read();
  if (!first) return { status: 'skipped', reason: 'domain deleted' };
  let row: typeof sendingDomains.$inferSelect = first;

  // A rotation's next key: switched to once its record is found.
  let rotated = false;
  let rotationError: string | undefined;
  let nextStatus: DkimStatus | null = null;
  const nextSelector = row.dkimNextSelector;
  if (nextSelector && row.dkimNextPublicKey) {
    const found = await checkDkim(deps.resolver, row.domain, nextSelector, row.dkimNextPublicKey);
    nextStatus = keep(found, row.dkimNextStatus ?? 'unchecked');
    if (nextStatus === 'verified') {
      try {
        const result = await switchToNextKey(deps, ctx, scope, nextSelector);
        if (result === 'rotated') {
          rotated = true;
          const [after] = await read();
          if (!after) return { status: 'skipped', reason: 'domain deleted' };
          row = after;
        } else if (result === 'not_owned') {
          rotationError = 'not_owned';
        } else {
          // Changed meanwhile (cancelled, replaced, or switched by another
          // run): carry on with the row as it is now.
          const [now] = await read();
          if (!now) return { status: 'skipped', reason: 'domain deleted' };
          row = now;
        }
      } catch (err) {
        // SES refused or failed: the rotation waits for the next check.
        rotationError = String((err as { name?: unknown }).name ?? 'Error').slice(0, 64);
      }
    }
  }

  const dns = await checkDomainDns(deps.resolver, row, { spfInclude: deps.spfInclude });
  const dkim = keep(dns.dkim, row.dkimStatus);
  let provider = { status: row.providerStatus, detail: row.providerDetail };
  let mailFrom: ProviderDomainResult['mailFrom'];
  let mailFromError: string | undefined;
  // Only a domain whose DKIM record proves control is registered with the provider.
  if (dkim === 'verified') {
    // Registered under a share lock on a fresh read of the row: deleting the
    // domain (which locks it for update) waits until this is done, so its
    // removal job always runs after any registration and never leaves an
    // identity behind with no domain row (slice 14 review).
    const synced = await withTenant(deps.db, ctx, async (tx) => {
      const [current] = await tx.select().from(sendingDomains).where(scope).for('share');
      if (!current) return null;
      const privateKeyPem = deps.secretBox.open(
        current.dkimPrivateKeyEnc,
        dkimKeyContext(current.organisationId, current.id),
      );
      return deps.providerDomains.sync({
        domain: current.domain,
        selector: current.dkimSelector,
        privateKeyPem,
        otherSelectors: [current.dkimNextSelector, current.dkimPreviousSelector].filter(
          (s): s is string => !!s,
        ),
        rotatedAt: current.dkimRotatedAt,
      });
    });
    if (!synced) return { status: 'skipped', reason: 'domain deleted' };
    mailFrom = synced.mailFrom;
    mailFromError = synced.mailFromError;
    // A provider outage keeps the last known registration status, as a failed
    // DNS lookup does: a brief SES error must not pause working campaigns.
    if (!(synced.detail === 'provider_error' && row.providerStatus !== 'pending')) {
      provider = { status: synced.status, detail: synced.detail };
    }
  }

  // The MAIL FROM SPF record is looked up here: SES checks only the MX.
  const mailFromDomain = mailFrom === undefined ? row.mailFromDomain : (mailFrom?.domain ?? null);
  let mailFromSpfFound: boolean | null = null;
  if (mailFromDomain) {
    const found = await checkMailFromSpf(deps.resolver, mailFromDomain);
    mailFromSpfFound =
      found ?? (mailFromDomain === row.mailFromDomain ? row.mailFromSpfFound : null);
  }

  // The tracking domain (ADR-0037), once DKIM proves control of the domain.
  const trackingHost = row.trackingHost;
  let trackingStatus: TrackingHostStatus | undefined;
  if (trackingHost && deps.tracking && dkim === 'verified') {
    trackingStatus = keep(
      await checkTrackingHost(deps.tracking, trackingHost),
      row.trackingStatus ?? 'unchecked',
    );
  }

  const spfError = dns.spf.status === 'error' && row.spfStatus !== 'unchecked';
  const dmarcError = dns.dmarc.status === 'error' && row.dmarcStatus !== 'unchecked';
  const next = {
    dkimStatus: dkim,
    spfStatus: keep(dns.spf.status, row.spfStatus),
    spfDetail: spfError ? row.spfDetail : dns.spf.detail,
    spfLookups: spfError ? row.spfLookups : dns.spf.lookups,
    dmarcStatus: keep(dns.dmarc.status, row.dmarcStatus),
    dmarcDetail: dmarcError ? row.dmarcDetail : dns.dmarc.detail,
    providerStatus: provider.status,
    providerDetail: provider.detail,
    // Absent: not learnt this time, so what is stored stays (ADR-0032).
    ...(mailFrom === undefined
      ? {}
      : {
          mailFromDomain: mailFrom?.domain ?? null,
          mailFromMx: mailFrom?.mx ?? null,
          mailFromStatus: mailFrom?.status ?? null,
        }),
    mailFromSpfFound,
    // Only if the same rotation is still in progress: one started or
    // cancelled since this check read the row is left as it is.
    ...(nextSelector && nextStatus && !rotated
      ? {
          dkimNextStatus: sql<DkimStatus>`case when ${sendingDomains.dkimNextSelector} = ${nextSelector}
            then ${nextStatus} else ${sendingDomains.dkimNextStatus} end`,
        }
      : {}),
    // Likewise only if the host is still the one checked.
    ...(trackingStatus
      ? {
          trackingStatus: sql<TrackingHostStatus>`case when ${sendingDomains.trackingHost} = ${trackingHost}
            then ${trackingStatus} else ${sendingDomains.trackingStatus} end`,
        }
      : {}),
  };
  const wasReady = isDomainReady(row);
  const ready = isDomainReady(next);
  const now = new Date();

  await withTenant(deps.db, ctx, async (tx) => {
    const updated = await tx
      .update(sendingDomains)
      .set({
        ...next,
        lastCheckedAt: now,
        verifiedAt: ready && !row.verifiedAt ? now : row.verifiedAt,
        updatedAt: now,
      })
      .where(scope)
      .returning({ id: sendingDomains.id });
    if (updated.length === 0 || ready === wasReady) return;
    await recordAudit(tx, {
      organisationId: job.organisationId,
      actorUserId: null,
      action: ready ? 'sending_domain.verified' : 'sending_domain.verification_lost',
      targetType: 'sending_domain',
      targetId: row.id,
      metadata: { domain: row.domain, dkim, provider: provider.status },
    });
  });
  return {
    status: 'checked',
    ready,
    dkim,
    spf: next.spfStatus,
    dmarc: next.dmarcStatus,
    ...(mailFromError ? { mailFromError } : {}),
    ...(rotated ? { rotated } : {}),
    ...(trackingStatus ? { tracking: trackingStatus } : {}),
    ...(rotationError ? { rotationError } : {}),
  };
}

/**
 * The switch (ADR-0035), under the row's lock: the provider gets the new key
 * first, then the row takes it as current and keeps the old selector, whose
 * record can be removed a week later. A rotation cancelled or replaced
 * meanwhile is left alone.
 */
async function switchToNextKey(
  deps: DomainCheckDeps,
  ctx: { organisationId: string; userId: null },
  scope: ReturnType<typeof and>,
  nextSelector: string,
): Promise<'rotated' | 'not_owned' | 'changed'> {
  return withTenant(deps.db, ctx, async (tx) => {
    const [current] = await tx.select().from(sendingDomains).where(scope).for('update');
    if (
      !current ||
      current.dkimNextSelector !== nextSelector ||
      !current.dkimNextPublicKey ||
      !current.dkimNextPrivateKeyEnc
    ) {
      return 'changed';
    }
    const context = dkimKeyContext(current.organisationId, current.id);
    const result = await deps.providerDomains.rotate({
      domain: current.domain,
      selector: nextSelector,
      privateKeyPem: deps.secretBox.open(current.dkimNextPrivateKeyEnc, context),
      otherSelectors: [current.dkimSelector, current.dkimPreviousSelector].filter(
        (s): s is string => !!s,
      ),
    });
    if (result === 'not_owned') return 'not_owned';
    const now = new Date();
    await tx
      .update(sendingDomains)
      .set({
        dkimSelector: nextSelector,
        dkimPublicKey: current.dkimNextPublicKey,
        // Sealed under the same row context: moved, not opened and sealed again.
        dkimPrivateKeyEnc: current.dkimNextPrivateKeyEnc,
        dkimStatus: 'verified',
        dkimNextSelector: null,
        dkimNextPublicKey: null,
        dkimNextPrivateKeyEnc: null,
        dkimNextStatus: null,
        dkimRotationRequestedAt: null,
        dkimPreviousSelector: current.dkimSelector,
        dkimRotatedAt: now,
        updatedAt: now,
      })
      .where(scope);
    await recordAudit(tx, {
      organisationId: current.organisationId,
      actorUserId: null,
      action: 'sending_domain.dkim_rotated',
      targetType: 'sending_domain',
      targetId: current.id,
      metadata: {
        domain: current.domain,
        selector: nextSelector,
        previousSelector: current.dkimSelector,
      },
    });
    return 'rotated';
  });
}

export async function handleDomainRemove(
  deps: Pick<DomainCheckDeps, 'providerDomains'>,
  job: DomainRemoveJob,
): Promise<void> {
  await deps.providerDomains.remove(job);
}
