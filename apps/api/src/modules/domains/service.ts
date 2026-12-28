/**
 * Sending domains (ADR-0011): what to publish, what is wrong, and which
 * domain covers a sender address.
 */
import { and, eq } from 'drizzle-orm';
import {
  coveringDomain,
  emailDomain,
  isDomainReady,
  normaliseDomain,
  type DnsRecordInstruction,
  type DomainIssue,
  type SendingDomain,
} from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import { sendingDomains } from '../../db/schema/index.js';
import { dkimRecordName, dkimRecordValue } from '../../delivery/dkim.js';

export type SendingDomainRow = typeof sendingDomains.$inferSelect;

export interface DomainViewOptions {
  /** The SPF include the platform asks for, if any. */
  spfInclude?: string;
  /** The host a tracking domain's CNAME names (ADR-0037). */
  trackingTarget: string;
}

export const DMARC_STARTER = 'v=DMARC1; p=none; adkim=r; aspf=r';

/**
 * After a DKIM rotation (ADR-0035) the old record stays a week: receivers may
 * still check mail signed before the switch (delayed, retried, forwarded).
 * The page mentions it for 30 days.
 */
export const PREVIOUS_DKIM_KEEP_MS = 7 * 24 * 3600_000;
export const PREVIOUS_DKIM_SHOWN_MS = 30 * 24 * 3600_000;

function previousDkim(row: SendingDomainRow, now = Date.now()) {
  if (!row.dkimPreviousSelector || !row.dkimRotatedAt) return null;
  if (now - row.dkimRotatedAt.getTime() > PREVIOUS_DKIM_SHOWN_MS) return null;
  return {
    selector: row.dkimPreviousSelector,
    recordName: dkimRecordName(row.dkimPreviousSelector, row.domain),
    rotatedAt: row.dkimRotatedAt.toISOString(),
    removableAfter: new Date(row.dkimRotatedAt.getTime() + PREVIOUS_DKIM_KEEP_MS).toISOString(),
  };
}

export function domainRecords(
  row: SendingDomainRow,
  options: DomainViewOptions,
): DnsRecordInstruction[] {
  const records: DnsRecordInstruction[] = [
    {
      purpose: 'dkim',
      type: 'TXT',
      name: dkimRecordName(row.dkimSelector, row.domain),
      value: dkimRecordValue(row.dkimPublicKey),
      required: true,
      done: row.dkimStatus === 'verified',
    },
  ];
  // A rotation's new key (ADR-0035): published beside the current one.
  if (row.dkimNextSelector && row.dkimNextPublicKey) {
    records.push({
      purpose: 'dkim_next',
      type: 'TXT',
      name: dkimRecordName(row.dkimNextSelector, row.domain),
      value: dkimRecordValue(row.dkimNextPublicKey),
      // Not needed to send, but needed to finish the rotation.
      required: true,
      done: row.dkimNextStatus === 'verified',
    });
  }
  // Without a platform include, suggesting an SPF record could break the
  // domain's other mail (its own mail servers): only explained, not prescribed.
  if (options.spfInclude) {
    records.push({
      purpose: 'spf',
      type: 'TXT',
      name: row.domain,
      value: `v=spf1 include:${options.spfInclude} ~all`,
      required: false,
      done: row.spfStatus === 'ok',
    });
  }
  // The custom MAIL FROM domain's records (ADR-0032): recommended, never required.
  if (row.mailFromDomain && row.mailFromMx) {
    records.push(
      {
        purpose: 'mail_from_mx',
        type: 'MX',
        name: row.mailFromDomain,
        value: row.mailFromMx,
        priority: 10,
        required: false,
        // SES's answer: it looks up only the MX record.
        done: row.mailFromStatus === 'verified',
      },
      {
        purpose: 'mail_from_spf',
        type: 'TXT',
        name: row.mailFromDomain,
        value: 'v=spf1 include:amazonses.com ~all',
        required: false,
        // Mailora's own lookup.
        done: row.mailFromSpfFound === true,
      },
    );
  }
  if (row.trackingHost) {
    records.push({
      purpose: 'tracking',
      type: 'CNAME',
      name: row.trackingHost,
      value: options.trackingTarget,
      required: false,
      done: row.trackingStatus === 'live' || row.trackingStatus === 'awaiting_certificate',
    });
  }
  records.push({
    purpose: 'dmarc',
    type: 'TXT',
    name: `_dmarc.${row.domain}`,
    value: DMARC_STARTER,
    required: false,
    done: ['none', 'quarantine', 'reject'].includes(row.dmarcStatus),
  });
  return records;
}

export function domainIssues(row: SendingDomainRow, options: DomainViewOptions): DomainIssue[] {
  const issues: DomainIssue[] = [];
  const add = (severity: DomainIssue['severity'], code: string, message: string) =>
    issues.push({ severity, code, message });
  const dkimName = dkimRecordName(row.dkimSelector, row.domain);

  switch (row.dkimStatus) {
    case 'unchecked':
      add('info', 'DKIM_UNCHECKED', 'Mailora has not looked up the DNS records yet.');
      break;
    case 'not_found':
      add(
        'error',
        'DKIM_NOT_FOUND',
        `No DKIM record at ${dkimName} yet. Publish the record below; DNS changes can take up to 48 hours to appear everywhere.`,
      );
      break;
    case 'mismatch':
      add(
        'error',
        'DKIM_MISMATCH',
        `The record at ${dkimName} does not hold this domain's key. Copy the value again exactly, as one TXT record.`,
      );
      break;
    case 'error':
      add(
        'warning',
        'DNS_UNAVAILABLE',
        'DNS could not be checked just now. Mailora tries again automatically.',
      );
      break;
    case 'verified':
      break;
  }

  if (row.dkimNextSelector) {
    const nextName = dkimRecordName(row.dkimNextSelector, row.domain);
    if (row.dkimNextStatus === 'verified') {
      // Found, but the switch did not happen (the provider refused or failed).
      add(
        'warning',
        'DKIM_ROTATION_STUCK',
        `Mailora found the new DKIM record at ${nextName} but could not switch to the new key yet. It tries again at the next check; your emails are signed with the current key until then. Contact support if this stays.`,
      );
    } else {
      add(
        row.dkimNextStatus === 'mismatch' ? 'warning' : 'info',
        'DKIM_ROTATION_PENDING',
        row.dkimNextStatus === 'mismatch'
          ? `The record at ${nextName} does not hold the new key. Copy the value again exactly, as one TXT record.`
          : `Publish the new DKIM record at ${nextName}, keeping the current one. Mailora looks for it every hour during the first week (or now, with Check now) and then switches to the new key; until then your emails are signed with the current key.`,
      );
    }
  }
  const previous = previousDkim(row);
  if (previous) {
    const removable = Date.now() >= Date.parse(previous.removableAfter);
    add(
      'info',
      'DKIM_ROTATED',
      removable
        ? `Mailora signs with the new DKIM key. You can now remove the old record at ${previous.recordName}.`
        : `Mailora signs with the new DKIM key. Keep the old record at ${previous.recordName} until ${previous.removableAfter.slice(0, 16).replace('T', ' ')} UTC: emails sent before the switch may still be checked against it. If the old key was exposed, remove it now instead.`,
    );
  }

  switch (row.trackingHost ? row.trackingStatus : null) {
    case 'not_found':
      add(
        'info',
        'TRACKING_NOT_FOUND',
        `No CNAME record at ${row.trackingHost} yet. If your DNS host offers to proxy the record, turn that off. Until it is found, tracked links use Mailora's own address.`,
      );
      break;
    case 'mismatch':
      add(
        'warning',
        'TRACKING_MISMATCH',
        `The CNAME record at ${row.trackingHost} points somewhere else. Set its value to ${options.trackingTarget}.`,
      );
      break;
    case 'awaiting_certificate':
      add(
        'info',
        'TRACKING_AWAITING_CERTIFICATE',
        `The record for ${row.trackingHost} is right. Mailora is setting up its secure certificate; until then tracked links use Mailora's own address.`,
      );
      break;
    default:
      break;
  }

  if (row.dkimStatus === 'verified') {
    if (
      row.mailFromDomain &&
      (row.mailFromStatus === 'pending' || row.mailFromSpfFound !== true) &&
      row.providerStatus === 'verified'
    ) {
      add(
        'info',
        'MAIL_FROM_PENDING',
        `Publish the MX and TXT records for ${row.mailFromDomain} so your emails' SPF check matches your domain too. Until both are found your emails still send, with the email provider's own return address. If ${row.mailFromDomain} is already used for something else, leave these records out.`,
      );
    }
    if (row.providerStatus === 'pending') {
      add(
        'info',
        'PROVIDER_PENDING',
        'Waiting for the email provider to confirm the domain. This usually takes minutes, and at most 72 hours.',
      );
    } else if (row.providerStatus === 'failed') {
      add(
        'error',
        'PROVIDER_FAILED',
        row.providerDetail === 'domain_in_use'
          ? 'Another Mailora organisation already sends from this domain.'
          : row.providerDetail === 'provider_dkim_failed'
            ? 'The email provider could not find the DKIM record. Check it is still published; Mailora tries again automatically.'
            : 'The email provider did not accept this domain. Mailora tries again automatically; contact support if this stays.',
      );
    }
  }

  switch (row.spfStatus) {
    case 'missing':
      if (options.spfInclude) {
        add('warning', 'SPF_MISSING', 'No SPF record. Publish the SPF record below.');
      } else {
        add(
          'info',
          'SPF_MISSING',
          "No SPF record. Mailora's mail is authenticated with DKIM; an SPF record also protects the domain's other mail from spoofing.",
        );
      }
      break;
    case 'invalid':
      add(
        'warning',
        'SPF_INVALID',
        row.spfDetail === 'multiple_records'
          ? 'The domain has more than one SPF record, which receivers treat as an error. Merge them into one.'
          : row.spfDetail === 'too_many_lookups'
            ? `The SPF record needs more than 10 DNS lookups${row.spfLookups ? ` (${row.spfLookups})` : ''}, which receivers treat as an error. Remove includes you no longer use.`
            : row.spfDetail === 'allows_everyone'
              ? 'The SPF record ends in +all, which lets anyone send as this domain. Use ~all or -all.'
              : 'The SPF record is not valid.',
      );
      break;
    case 'not_included':
      add(
        'warning',
        'SPF_INCLUDE_MISSING',
        `Add include:${options.spfInclude ?? ''} to the domain's SPF record.`,
      );
      break;
    default:
      break;
  }

  switch (row.dmarcStatus) {
    case 'missing':
      add(
        'warning',
        'DMARC_MISSING',
        'No DMARC record. Gmail and Yahoo require one from bulk senders; start with the record below (p=none only monitors).',
      );
      break;
    case 'none':
      add(
        'info',
        'DMARC_MONITORING',
        'DMARC only monitors (p=none). Once your reports show your mail passing, consider p=quarantine.',
      );
      break;
    case 'invalid':
      add(
        'warning',
        'DMARC_INVALID',
        row.dmarcDetail === 'multiple_records'
          ? 'The domain has more than one DMARC record, so receivers ignore DMARC. Keep one.'
          : 'The DMARC record is not valid (its p= must be none, quarantine or reject).',
      );
      break;
    default:
      break;
  }
  if (row.dmarcDetail === 'strict_alignment') {
    add(
      'info',
      'DMARC_STRICT_ALIGNMENT',
      `Your DMARC record asks for strict DKIM alignment (adkim=s), so Mailora signs mail sent from ${row.domain} itself but not from its subdomains. Add a subdomain you send from as its own domain.`,
    );
  }
  return issues;
}

export function domainView(row: SendingDomainRow, options: DomainViewOptions): SendingDomain {
  return {
    id: row.id,
    domain: row.domain,
    ready: isDomainReady(row),
    dkim: { status: row.dkimStatus, selector: row.dkimSelector },
    dkimRotation:
      row.dkimNextSelector && row.dkimNextStatus && row.dkimRotationRequestedAt
        ? {
            selector: row.dkimNextSelector,
            status: row.dkimNextStatus,
            requestedAt: row.dkimRotationRequestedAt.toISOString(),
          }
        : null,
    previousDkim: previousDkim(row),
    spf: { status: row.spfStatus, detail: row.spfDetail, lookups: row.spfLookups },
    dmarc: { status: row.dmarcStatus, detail: row.dmarcDetail },
    provider: { status: row.providerStatus, detail: row.providerDetail },
    mailFrom:
      row.mailFromDomain && row.mailFromStatus
        ? {
            domain: row.mailFromDomain,
            status: row.mailFromStatus,
            spfPublished: row.mailFromSpfFound === true,
          }
        : null,
    tracking:
      row.trackingHost && row.trackingStatus
        ? { host: row.trackingHost, status: row.trackingStatus }
        : null,
    // A check that has not run within 10 minutes failed: stop showing (and
    // polling for) it, so "Check now" can be pressed again.
    checking:
      row.checkRequestedAt !== null &&
      (row.lastCheckedAt === null || row.checkRequestedAt > row.lastCheckedAt) &&
      Date.now() - row.checkRequestedAt.getTime() < 10 * 60_000,
    lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
    verifiedAt: row.verifiedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    records: domainRecords(row, options),
    issues: domainIssues(row, options),
  };
}

/** The organisation's ready domain covering a sender address, if any. */
export async function readyDomainForSender(
  tx: Transaction,
  organisationId: string,
  fromEmail: string,
): Promise<SendingDomainRow | null> {
  const rows = await tx
    .select()
    .from(sendingDomains)
    .where(
      and(
        eq(sendingDomains.organisationId, organisationId),
        eq(sendingDomains.dkimStatus, 'verified'),
      ),
    );
  // Domains are stored in ASCII (punycode): compare the sender's the same way.
  const sender = emailDomain(fromEmail);
  const ascii = (normaliseDomain(sender) ?? sender).toLowerCase();
  // Under strict DKIM alignment (adkim=s) a domain's key passes only for mail
  // from exactly that domain, so it does not cover subdomains (AUD-178).
  return coveringDomain(
    ascii,
    rows.filter(
      (r) => isDomainReady(r) && (r.dmarcDetail !== 'strict_alignment' || r.domain === ascii),
    ),
  );
}
