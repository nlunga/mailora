/**
 * Campaign checks (brief §11): sender details, subject, recipients, the
 * email's links and merge tags, an unsubscribe link, who it is from, and the
 * sending domain. Errors block scheduling and sending; warnings do not.
 * Run when the checks are viewed, when a campaign is scheduled, and again
 * when it is queued.
 */
import { eq } from 'drizzle-orm';
import {
  CAMPAIGN_LIMITS,
  isFreeMailDomain,
  emailDomain,
  findMergeTags,
  hasMalformedMergeTag,
  knownMergeTags,
  lintEmailDocument,
  type CampaignCheck,
  type CampaignIssue,
  type EmailDocument,
} from '@mailora/shared';
import { readyDomainForSender } from '../domains/service.js';
import { countUsage, entitlements } from '../billing/entitlements.js';
import type { Transaction } from '../../db/client.js';
import { customFields, organisations } from '../../db/schema/index.js';
import { segmentTimeoutError, setSegmentTimeout } from '../segments/service.js';
import { countRecipients, recipientSelection, type RecipientSettings } from './recipients.js';

export interface CheckedCampaign extends RecipientSettings {
  fromName: string;
  fromEmail: string;
  replyTo: string;
  subject: string;
}

/** Design issues that stop a campaign being sent (warnings in the builder). */
const BLOCKING_IN_CAMPAIGNS = new Set(['UNSUBSCRIBE_MISSING']);

export async function organisationMergeTags(tx: Transaction, organisationId: string) {
  const fields = await tx
    .select({ key: customFields.key })
    .from(customFields)
    .where(eq(customFields.organisationId, organisationId));
  return knownMergeTags(fields.map((f) => f.key));
}

export type DomainPolicy = 'require' | 'warn';

function senderIssues(
  c: CheckedCampaign,
  domainReady: boolean,
  policy: DomainPolicy,
): CampaignIssue[] {
  const issues: CampaignIssue[] = [];
  const add = (
    severity: CampaignIssue['severity'],
    field: CampaignIssue['field'],
    code: string,
    message: string,
  ) => issues.push({ severity, field, code, message });
  if (!c.fromName) add('error', 'fromName', 'SENDER_NAME_MISSING', 'Enter the sender name.');
  if (!c.fromEmail) {
    add('error', 'fromEmail', 'SENDER_EMAIL_MISSING', 'Enter the sender email address.');
  } else {
    const domain = emailDomain(c.fromEmail);
    if (isFreeMailDomain(domain)) {
      add(
        'error',
        'fromEmail',
        'SENDER_FREE_MAIL',
        `Use an address at your own domain: ${domain} rejects email sent in its name by other services.`,
      );
    } else if (!domainReady) {
      add(
        policy === 'require' ? 'error' : 'warning',
        'fromEmail',
        'SENDER_DOMAIN_UNVERIFIED',
        policy === 'require'
          ? `${domain} is not a verified sending domain. Verify it under Deliverability, then send.`
          : `${domain} is not a verified sending domain. This server sends unsigned mail from unverified domains (development only).`,
      );
    }
  }
  if (!c.subject) {
    add('error', 'subject', 'SUBJECT_MISSING', 'Enter a subject line.');
  } else {
    if (c.subject.length > CAMPAIGN_LIMITS.subjectComfortable) {
      add(
        'warning',
        'subject',
        'SUBJECT_LONG',
        `Most inboxes show about ${CAMPAIGN_LIMITS.subjectComfortable} characters of a subject; this one has ${c.subject.length}.`,
      );
    }
  }
  return issues;
}

/** The subject's merge tags, against the organisation's tags. */
function subjectIssues(subject: string, tags: ReadonlySet<string>): CampaignIssue[] {
  const issues: CampaignIssue[] = [];
  if (hasMalformedMergeTag(subject)) {
    issues.push({
      severity: 'error',
      field: 'subject',
      code: 'MERGE_TAG_MALFORMED',
      message: 'The subject has a merge tag that is not written correctly.',
    });
  }
  for (const tag of findMergeTags(subject)) {
    if (!tags.has(tag.name) || tag.name === 'unsubscribe_url') {
      issues.push({
        severity: 'error',
        field: 'subject',
        code: 'MERGE_TAG_UNKNOWN',
        message: `The subject uses {{${tag.name}}}, which is not available here.`,
      });
    }
  }
  return issues;
}

/** Issues from the email itself, with unsubscribe and footer rules for campaigns. */
function contentIssues(
  doc: EmailDocument,
  tags: ReadonlySet<string>,
  organisationName: string,
): CampaignIssue[] {
  const issues: CampaignIssue[] = lintEmailDocument(doc, { mergeTags: tags }).map((i) => ({
    ...i,
    severity: BLOCKING_IN_CAMPAIGNS.has(i.code) ? 'error' : i.severity,
    field: 'content' as const,
  }));
  // Recipients should see who the email is from (anti-spam laws ask for it).
  const json = JSON.stringify(doc).toLowerCase();
  if (
    !json.includes('{{organisation.name') &&
    !(organisationName && json.includes(organisationName.toLowerCase()))
  ) {
    issues.push({
      severity: 'warning',
      field: 'content',
      code: 'FOOTER_SENDER_MISSING',
      message: `Say who the email is from, for example with {{organisation.name}} and your postal address in the footer.`,
    });
  }
  return issues;
}

const ORDER = { error: 0, warning: 1, info: 2 } as const;

export async function checkCampaign(
  tx: Transaction,
  organisationId: string,
  campaign: CheckedCampaign,
  doc: EmailDocument,
  options: { countRecipients?: boolean; domainPolicy?: DomainPolicy } = {},
): Promise<CampaignCheck> {
  const tags = await organisationMergeTags(tx, organisationId);
  const [org] = await tx
    .select({ name: organisations.name })
    .from(organisations)
    .where(eq(organisations.id, organisationId));
  const domainReady =
    campaign.fromEmail !== '' &&
    (await readyDomainForSender(tx, organisationId, campaign.fromEmail)) !== null;
  const issues: CampaignIssue[] = [
    ...senderIssues(campaign, domainReady, options.domainPolicy ?? 'require'),
    ...subjectIssues(campaign.subject, tags),
    ...contentIssues(doc, tags, org?.name ?? ''),
  ];

  let recipients: number | null = null;
  let leftOut: number | null = null;
  const selection = await recipientSelection(tx, organisationId, campaign);
  if ('problems' in selection) {
    issues.push(...selection.problems);
  } else if (options.countRecipients !== false) {
    try {
      // In a savepoint: a cancelled count must not abort the caller's transaction.
      ({ recipients, leftOut } = await tx.transaction(async (sp) => {
        await setSegmentTimeout(sp);
        return countRecipients(sp, selection);
      }));
    } catch (err) {
      const timeout = segmentTimeoutError(err);
      if (!timeout) throw err;
      issues.push({
        severity: 'error',
        field: 'segmentId',
        code: 'SEGMENT_TOO_SLOW',
        message: timeout.message,
      });
    }
    if (recipients === 0) {
      issues.push({
        severity: 'error',
        field: 'audienceId',
        code: 'NO_RECIPIENTS',
        message:
          'Nobody would receive this campaign: no subscribed contacts match the audience, segment and exclusions.',
      });
    }
  }

  issues.push(...(await planIssues(tx, organisationId, recipients)));

  issues.sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
  return {
    ready: !issues.some((i) => i.severity === 'error'),
    issues,
    recipients,
    leftOut,
  };
}

/**
 * Plan limits that stop a send (ADR-0016): more contacts than the plan
 * allows, or fewer emails left this month than the campaign would send.
 */
async function planIssues(
  tx: Transaction,
  organisationId: string,
  recipients: number | null,
): Promise<CampaignIssue[]> {
  const issues: CampaignIssue[] = [];
  const { plan } = await entitlements(tx, organisationId);
  const contactLimit = plan.limits.contacts;
  if (contactLimit !== null) {
    const contacts = await countUsage(tx, organisationId, 'contacts', contactLimit + 1);
    if (contacts > contactLimit) {
      issues.push({
        severity: 'error',
        field: 'plan',
        code: 'PLAN_CONTACTS_OVER',
        message: `Your organisation has more contacts than the ${plan.name} plan allows (${contactLimit.toLocaleString('en-ZA')}). Upgrade under Settings → Billing, or delete contacts, to send.`,
      });
    }
  }
  const emailLimit = plan.limits.monthlyEmails;
  if (emailLimit !== null && recipients !== null && recipients > 0) {
    const left = Math.max(0, emailLimit - (await countUsage(tx, organisationId, 'monthlyEmails')));
    if (recipients > left) {
      issues.push({
        severity: 'error',
        field: 'plan',
        code: 'PLAN_EMAILS_OVER',
        message: `This campaign would send ${recipients.toLocaleString('en-ZA')} emails, but ${left.toLocaleString('en-ZA')} are left this month on the ${plan.name} plan. Upgrade under Settings → Billing, or wait for next month.`,
      });
    }
  }
  return issues;
}
