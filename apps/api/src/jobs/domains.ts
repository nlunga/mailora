/**
 * Sending domain checks (ADR-0011): DNS records, then (once DKIM proves the
 * organisation controls the domain) the provider registration. Results are
 * statuses and codes; a passing domain becomes ready to send from.
 *
 * A DNS lookup that fails (timeout, server failure) keeps the last known
 * status rather than taking a working domain out of service.
 */
import { and, eq } from 'drizzle-orm';
import { isDomainReady, type DkimStatus, type DmarcStatus, type SpfStatus } from '@mailora/shared';
import type { Database } from '../db/client.js';
import { sendingDomains } from '../db/schema/index.js';
import { withTenant } from '../db/tenant.js';
import { dkimKeyContext } from '../delivery/dkim.js';
import { checkDomainDns, type TxtResolver } from '../delivery/dns-check.js';
import type { ProviderDomains } from '../delivery/provider-domains.js';
import { recordAudit } from '../lib/audit.js';
import type { SecretBox } from '../lib/secret-box.js';
import type { DomainCheckJob, DomainRemoveJob } from './queue.js';

export interface DomainCheckDeps {
  db: Database;
  resolver: TxtResolver;
  providerDomains: ProviderDomains;
  secretBox: SecretBox;
  spfInclude?: string;
}

export type DomainCheckOutcome =
  | { status: 'skipped'; reason: string }
  | { status: 'checked'; ready: boolean; dkim: DkimStatus; spf: SpfStatus; dmarc: DmarcStatus };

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
  const [row] = await withTenant(deps.db, ctx, (tx) =>
    tx.select().from(sendingDomains).where(scope),
  );
  if (!row) return { status: 'skipped', reason: 'domain deleted' };

  const dns = await checkDomainDns(deps.resolver, row, { spfInclude: deps.spfInclude });
  const dkim = keep(dns.dkim, row.dkimStatus);
  let provider = { status: row.providerStatus, detail: row.providerDetail };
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
      });
    });
    if (!synced) return { status: 'skipped', reason: 'domain deleted' };
    // A provider outage keeps the last known registration status, as a failed
    // DNS lookup does: a brief SES error must not pause working campaigns.
    if (!(synced.detail === 'provider_error' && row.providerStatus !== 'pending')) {
      provider = synced;
    }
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
  };
}

export async function handleDomainRemove(
  deps: Pick<DomainCheckDeps, 'providerDomains'>,
  job: DomainRemoveJob,
): Promise<void> {
  await deps.providerDomains.remove(job);
}
