import { and, eq, gt, isNull, ne, sql } from 'drizzle-orm';
import {
  EXPORT_KIND_LABELS,
  EXPORT_LIMITS,
  FORM_LIMITS,
  ROLE_LABELS,
  formatRand,
} from '@mailora/shared';
import type { Database } from '../db/client.js';
import { dataExports, invitations, organisations, userTokens, users } from '../db/schema/index.js';
import { withTenant } from '../db/tenant.js';
import type { Mailer } from '../mail/mailer.js';
import {
  billingNoticeTemplate,
  billingReceiptTemplate,
  emailChangeRequestedTemplate,
  emailChangeTakenTemplate,
  emailChangeTemplate,
  emailChangedTemplate,
  exportReadyTemplate,
  mfaChangedTemplate,
  formConfirmationTemplate,
  invitationTemplate,
  passwordChangedTemplate,
  passwordResetTemplate,
  platformAlertTemplate,
  verifyEmailTemplate,
  type RenderedEmail,
} from '../mail/templates.js';
import { hashToken } from '../modules/auth/sessions.js';
import {
  INVITATION_TTL_MS,
  TOKEN_TTL_MS,
  issueEmailChangeUndoToken,
  issueUserToken,
  newRawToken,
} from '../modules/auth/tokens.js';
import {
  QUEUES,
  type BillingNotice,
  type BillingRecipient,
  type JobSender,
  type PlatformEmailJob,
} from './queue.js';
import { transactionExecutor } from './tx-executor.js';

export interface PlatformEmailDeps {
  db: Database;
  mailer: Mailer;
  appOrigin: string;
  /** Fans billing emails out per recipient; without it they go in one loop. */
  jobs?: JobSender;
}

export type PlatformEmailOutcome =
  { status: 'sent'; messageId: string } | { status: 'skipped'; reason: string };

/**
 * Handle one platform email job. The token (if any) is committed before the
 * message is sent, so a delivered link always works. A retry after a send
 * failure mints a fresh token and invalidates the previous one.
 */
export async function handlePlatformEmail(
  deps: PlatformEmailDeps,
  job: PlatformEmailJob,
): Promise<PlatformEmailOutcome> {
  const link = (path: string, token: string) =>
    `${deps.appOrigin}${path}?token=${encodeURIComponent(token)}`;

  if (job.kind === 'form-confirmation') {
    // The token is minted here and committed before sending (ADR-0014): the
    // queue never holds it, and a retry replaces the previous link.
    const prepared = await withTenant(
      deps.db,
      { organisationId: job.organisationId, userId: null },
      async (tx) => {
        const token = newRawToken();
        const [row] = (
          await tx.execute<{ email: string; organisation_name: string }>(sql`
            update form_confirmations fc
            set token_hash = ${hashToken(token)}, sent_at = now()
            from contacts c, organisations o
            where fc.organisation_id = ${job.organisationId} and fc.id = ${job.confirmationId}
              and fc.confirmed_at is null and fc.expires_at > now()
              and c.organisation_id = fc.organisation_id and c.id = fc.contact_id
              and c.email_status = 'active'
              and o.id = fc.organisation_id
            returning c.email, o.name as organisation_name`)
        ).rows;
        return row ? { row, token } : null;
      },
    );
    if (!prepared) return { status: 'skipped', reason: 'confirmation no longer needed' };
    return send(
      deps,
      prepared.row.email,
      formConfirmationTemplate({
        organisationName: prepared.row.organisation_name,
        url: `${deps.appOrigin}/f/confirm/${encodeURIComponent(prepared.token)}`,
        validDays: FORM_LIMITS.confirmationDays,
      }),
    );
  }

  if (job.kind === 'billing-receipt' || job.kind === 'billing-notice') {
    return sendBilling(deps, job);
  }

  if (job.kind === 'platform-alert') {
    return sendPlatformAlert(deps, job);
  }

  if (job.kind === 'invitation') {
    const prepared = await withTenant(
      deps.db,
      { organisationId: job.organisationId, userId: null },
      async (tx) => {
        const [row] = await tx
          .select({
            email: invitations.email,
            role: invitations.role,
            expiresAt: invitations.expiresAt,
            organisationName: organisations.name,
            inviterName: users.name,
          })
          .from(invitations)
          .innerJoin(organisations, eq(organisations.id, invitations.organisationId))
          .leftJoin(users, eq(users.id, invitations.invitedByUserId))
          .where(
            and(
              eq(invitations.id, job.invitationId),
              eq(invitations.organisationId, job.organisationId),
              isNull(invitations.acceptedAt),
              isNull(invitations.revokedAt),
            ),
          )
          .limit(1);
        if (!row || row.expiresAt.getTime() <= Date.now()) return null;
        const token = newRawToken();
        // Still pending at write time (it may have been revoked or accepted
        // since the read); otherwise send nothing.
        const [written] = await tx
          .update(invitations)
          .set({ tokenHash: hashToken(token), lastSentAt: new Date(), updatedAt: new Date() })
          .where(
            and(
              eq(invitations.id, job.invitationId),
              isNull(invitations.acceptedAt),
              isNull(invitations.revokedAt),
            ),
          )
          .returning({ id: invitations.id });
        if (!written) return null;
        return { row, token };
      },
    );
    if (!prepared) return { status: 'skipped', reason: 'invitation no longer pending' };
    const { row, token } = prepared;
    return send(
      deps,
      row.email,
      invitationTemplate({
        inviterName: row.inviterName ?? 'A colleague',
        organisationName: row.organisationName,
        roleLabel: ROLE_LABELS[row.role],
        url: link('/invite', token),
        validDays: Math.round(INVITATION_TTL_MS / 86_400_000),
      }),
    );
  }

  const [user] = await deps.db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      verifiedAt: users.emailVerifiedAt,
      pendingEmail: users.pendingEmail,
      pendingEmailExpiresAt: users.pendingEmailExpiresAt,
    })
    .from(users)
    .where(eq(users.id, job.userId))
    .limit(1);
  if (!user) return { status: 'skipped', reason: 'user no longer exists' };

  switch (job.kind) {
    case 'verify-email': {
      if (user.verifiedAt) return { status: 'skipped', reason: 'already verified' };
      const token = await deps.db.transaction((tx) =>
        issueUserToken(tx, user.id, 'email_verification'),
      );
      return send(
        deps,
        user.email,
        verifyEmailTemplate({
          name: user.name,
          url: link('/verify-email', token),
          validHours: TOKEN_TTL_MS.email_verification / 3_600_000,
        }),
      );
    }
    case 'password-reset': {
      const token = await deps.db.transaction((tx) =>
        issueUserToken(tx, user.id, 'password_reset'),
      );
      return send(
        deps,
        user.email,
        passwordResetTemplate({
          name: user.name,
          url: link('/reset-password', token),
          validMinutes: TOKEN_TTL_MS.password_reset / 60_000,
        }),
      );
    }
    case 'password-changed':
      return send(
        deps,
        user.email,
        passwordChangedTemplate({
          name: user.name,
          resetUrl: `${deps.appOrigin}/forgot-password`,
          signedOut: job.signedOut ?? 'all',
        }),
      );
    case 'email-change':
      return sendEmailChange(deps, user, link);
    case 'email-change-requested': {
      // Read at send time: a change already confirmed or cancelled needs no notice.
      if (
        !user.pendingEmail ||
        !user.pendingEmailExpiresAt ||
        user.pendingEmailExpiresAt <= new Date()
      ) {
        return { status: 'skipped', reason: 'no change pending' };
      }
      return send(
        deps,
        user.email,
        emailChangeRequestedTemplate({
          name: user.name,
          newEmail: user.pendingEmail,
          resetUrl: `${deps.appOrigin}/forgot-password`,
        }),
      );
    }
    case 'email-changed': {
      // The undo link names the address it restores and is dated at the change
      // (AUD-387). None is sent once an undo was used after this change: the
      // account was taken back, and this notice goes to an address it left.
      const changedAt = job.changedAt ? new Date(job.changedAt) : new Date();
      const token = await deps.db.transaction(async (tx) => {
        const [undone] = await tx
          .select({ id: userTokens.id })
          .from(userTokens)
          .where(
            and(
              eq(userTokens.userId, user.id),
              eq(userTokens.purpose, 'email_change_undo'),
              gt(userTokens.usedAt, changedAt),
            ),
          )
          .limit(1);
        if (undone) return null;
        return issueEmailChangeUndoToken(tx, user.id, job.previousEmail, changedAt);
      });
      if (!token) return { status: 'skipped', reason: 'an undo was used after this change' };
      return send(
        deps,
        job.previousEmail,
        emailChangedTemplate({
          name: user.name,
          newEmail: user.email,
          undoUrl: link('/undo-email-change', token),
          validDays: TOKEN_TTL_MS.email_change_undo / (24 * 3600 * 1000),
        }),
      );
    }
    case 'export-ready': {
      // Read under the requester's own context: the row is theirs alone.
      const [row] = await withTenant(
        deps.db,
        { organisationId: job.organisationId, userId: user.id },
        (tx) =>
          tx
            .select({ kind: dataExports.kind, status: dataExports.status })
            .from(dataExports)
            .where(
              and(
                eq(dataExports.id, job.exportId),
                eq(dataExports.organisationId, job.organisationId),
              ),
            )
            .limit(1),
      );
      if (!row || row.status !== 'ready') return { status: 'skipped', reason: 'export not ready' };
      return send(
        deps,
        user.email,
        exportReadyTemplate({
          name: user.name,
          label: EXPORT_KIND_LABELS[row.kind],
          url: `${deps.appOrigin}/app/exports`,
          validDays: EXPORT_LIMITS.keepDays,
        }),
      );
    }
    case 'mfa-changed':
      return send(
        deps,
        user.email,
        mfaChangedTemplate({
          name: user.name,
          change: job.change,
          settingsUrl: `${deps.appOrigin}/app/settings/account`,
          resetUrl: `${deps.appOrigin}/forgot-password`,
        }),
      );
  }
}

/**
 * The confirmation link for a requested address, or, when another account
 * already uses it, a notice to that address instead. Either way the request
 * stays pending until it expires, so the requester cannot tell which (AUD-392).
 * The token names the address and is committed before sending; a retry
 * replaces it.
 */
async function sendEmailChange(
  deps: PlatformEmailDeps,
  user: { id: string; name: string },
  link: (path: string, token: string) => string,
): Promise<PlatformEmailOutcome> {
  const prepared = await deps.db.transaction(async (tx) => {
    const [current] = await tx
      .select({ pendingEmail: users.pendingEmail })
      .from(users)
      .where(and(eq(users.id, user.id), gt(users.pendingEmailExpiresAt, sql`now()`)))
      .for('update')
      .limit(1);
    const address = current?.pendingEmail;
    if (!address) return null;
    const [taken] = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.email, address), ne(users.id, user.id)))
      .limit(1);
    if (taken) {
      // No link: void any from an earlier attempt of this job.
      await tx
        .delete(userTokens)
        .where(
          and(
            eq(userTokens.userId, user.id),
            eq(userTokens.purpose, 'email_change'),
            isNull(userTokens.usedAt),
          ),
        );
      return { address, token: null };
    }
    return { address, token: await issueUserToken(tx, user.id, 'email_change', address) };
  });
  if (!prepared) return { status: 'skipped', reason: 'no change pending' };
  if (!prepared.token) {
    return send(
      deps,
      prepared.address,
      emailChangeTakenTemplate({ signInUrl: `${deps.appOrigin}/login` }),
    );
  }
  return send(
    deps,
    prepared.address,
    emailChangeTemplate({
      name: user.name,
      newEmail: prepared.address,
      url: link('/confirm-email', prepared.token),
      validHours: TOKEN_TTL_MS.email_change / 3_600_000,
    }),
  );
}

async function sendPlatformAlert(
  deps: PlatformEmailDeps,
  job: Extract<PlatformEmailJob, { kind: 'platform-alert' }>,
): Promise<PlatformEmailOutcome> {
  // Re-read at send time: a revoked or locked administrator gets nothing.
  const admins = (
    await deps.db.execute<{ user_id: string; email: string }>(
      sql`select user_id, email from app_platform_admin_recipients()`,
    )
  ).rows;
  const email = platformAlertTemplate({
    alerts: job.alerts,
    url: `${deps.appOrigin}/admin/monitoring`,
  });
  if (job.userId) {
    const admin = admins.find((a) => a.user_id === job.userId);
    if (!admin) return { status: 'skipped', reason: 'no longer an administrator' };
    return send(deps, admin.email, email);
  }
  if (admins.length === 0) return { status: 'skipped', reason: 'no administrators' };
  if (deps.jobs) {
    // All or none: a retry after a partial fan-out must not email anyone twice.
    const jobs = deps.jobs;
    await deps.db.transaction(async (tx) => {
      for (const admin of admins) {
        await jobs.send(
          QUEUES.platformEmail.name,
          { ...job, userId: admin.user_id },
          { db: transactionExecutor(tx) },
        );
      }
    });
    return { status: 'skipped', reason: `fanned out to ${admins.length}` };
  }
  let last: PlatformEmailOutcome = { status: 'skipped', reason: 'no administrators' };
  for (const admin of admins) last = await send(deps, admin.email, email);
  return last;
}

async function send(
  deps: PlatformEmailDeps,
  to: string,
  email: RenderedEmail,
): Promise<PlatformEmailOutcome> {
  try {
    const { messageId } = await deps.mailer.send({ to, ...email });
    return { status: 'sent', messageId };
  } catch (err) {
    // pg-boss stores a failed job's error. Transport errors can quote the
    // recipient or server response, so keep only non-identifying fields.
    throw new EmailDeliveryError(err);
  }
}

/** A delivery failure that is safe to persist and log: codes only, no addresses. */
export class EmailDeliveryError extends Error {
  readonly code: string | undefined;
  readonly responseCode: number | undefined;
  constructor(cause: unknown) {
    const detail = cause as { code?: unknown; responseCode?: unknown; name?: unknown };
    let code = typeof detail?.code === 'string' ? detail.code : undefined;
    // nodemailer tags every SES error ESES; the SDK's error name says which
    // (MessageRejected, AccessDeniedException…). Never its message, which may
    // quote the address.
    if (
      code === 'ESES' &&
      typeof detail.name === 'string' &&
      /^[A-Za-z]{1,60}$/.test(detail.name)
    ) {
      code = `ESES ${detail.name}`;
    }
    const responseCode = typeof detail?.responseCode === 'number' ? detail.responseCode : undefined;
    super(`Email delivery failed (${code ?? 'unknown'}${responseCode ? ` ${responseCode}` : ''})`);
    this.name = 'EmailDeliveryError';
    this.code = code;
    this.responseCode = responseCode;
  }
}

/**
 * Billing emails go to every owner (they hold billing:manage) and to the
 * billing address, if one is set. Each address gets its own message.
 */
async function sendBilling(
  deps: PlatformEmailDeps,
  job: Extract<PlatformEmailJob, { kind: 'billing-receipt' | 'billing-notice' }>,
): Promise<PlatformEmailOutcome> {
  const prepared = await withTenant(
    deps.db,
    { organisationId: job.organisationId, userId: null },
    async (tx) => {
      const owners = (
        await tx.execute<{ id: string; email: string }>(sql`
          select u.id, u.email from memberships m join users u on u.id = m.user_id
          where m.organisation_id = ${job.organisationId} and m.role = 'owner'
            and u.email_verified_at is not null
          order by u.id`)
      ).rows;
      const [profile] = (
        await tx.execute<{ billing_email: string | null }>(sql`
          select billing_email from organisation_billing_profiles
          where organisation_id = ${job.organisationId} and billing_email is not null`)
      ).rows;
      const all: Array<{ to: BillingRecipient; email: string }> = [
        ...owners.map((o) => ({ to: { userId: o.id }, email: o.email })),
        ...(profile?.billing_email &&
        !owners.some((o) => o.email.toLowerCase() === profile.billing_email!.toLowerCase())
          ? [{ to: { billingAddress: true as const }, email: profile.billing_email }]
          : []),
      ];
      const wanted = job.recipient;
      const chosen = wanted
        ? all.filter((r) =>
            'userId' in wanted
              ? 'userId' in r.to && r.to.userId === wanted.userId
              : 'billingAddress' in r.to,
          )
        : all;
      if (!wanted && deps.jobs && chosen.length > 1) {
        for (const r of chosen) {
          await deps.jobs.send(
            QUEUES.platformEmail.name,
            { ...job, recipient: r.to },
            {
              db: transactionExecutor(tx),
            },
          );
        }
        return 'fanned-out' as const;
      }
      const recipients = chosen.map((r) => r.email);
      const [org] = (
        await tx.execute<{ name: string; status: string }>(
          sql`select name, status from organisations where id = ${job.organisationId}`,
        )
      ).rows;
      if (!org || org.status !== 'active') return null;
      if (job.kind === 'billing-receipt') {
        const [invoice] = (
          await tx.execute<{ number: string; plan_name: string; total_minor: number }>(sql`
            select number, plan_name, total_minor from billing_invoices
            where organisation_id = ${job.organisationId} and id = ${job.invoiceId}`)
        ).rows;
        if (!invoice) return null;
        return {
          recipients,
          email: billingReceiptTemplate({
            organisationName: org.name,
            planName: invoice.plan_name,
            invoiceNumber: invoice.number,
            total: formatRand(invoice.total_minor),
            url: `${deps.appOrigin}/app/settings/billing/invoices/${job.invoiceId}`,
          }),
        };
      }
      const [sub] = (
        await tx.execute<{
          plan_name: string;
          pending_name: string | null;
          period_end: Date | null;
        }>(sql`
          select p.name as plan_name, pp.name as pending_name, s.current_period_end as period_end
          from organisation_subscriptions s
          join plans p on p.key = s.plan_key
          left join plans pp on pp.key = s.pending_plan_key
          where s.organisation_id = ${job.organisationId}`)
      ).rows;
      return {
        recipients,
        email: billingNoticeTemplate({
          organisationName: org.name,
          ...noticeText(job.notice, sub ?? null),
          url: `${deps.appOrigin}/app/settings/billing`,
        }),
      };
    },
  );
  if (prepared === 'fanned-out') return { status: 'skipped', reason: 'one job per recipient' };
  if (!prepared) return { status: 'skipped', reason: 'nothing to send' };
  if (prepared.recipients.length === 0) return { status: 'skipped', reason: 'no recipients' };
  let last: PlatformEmailOutcome = { status: 'skipped', reason: 'no recipients' };
  for (const to of prepared.recipients) last = await send(deps, to, prepared.email);
  return last;
}

function noticeText(
  notice: BillingNotice,
  sub: { plan_name: string; pending_name: string | null; period_end: Date | null } | null,
): { heading: string; body: string; action: string } {
  const plan = sub?.plan_name ?? 'paid';
  const until = sub?.period_end
    ? new Date(sub.period_end).toLocaleDateString('en-ZA', { dateStyle: 'long', timeZone: 'UTC' })
    : 'the end of the period';
  switch (notice) {
    case 'payment_failed':
      return {
        heading: 'Payment failed',
        body: `We could not take the payment for the ${plan} plan. The plan stays in place for a few days while you update your card; after that the Free plan's limits apply.`,
        action: 'Update your card',
      };
    case 'cancelled':
      return {
        heading: 'Plan cancelled',
        body: `The ${plan} plan will not renew. It stays in place until ${until}; then the Free plan's limits apply. Nothing is deleted.`,
        action: 'Keep my plan',
      };
    case 'ended':
      return {
        heading: 'Now on the Free plan',
        body: `The ${plan} plan has ended and the Free plan's limits apply. Nothing was deleted, but growth beyond those limits is paused until you choose a plan.`,
        action: 'Choose a plan',
      };
    case 'plan_changed':
      return {
        heading: 'Plan changed',
        body: `Your organisation is now on the ${plan} plan.`,
        action: 'See billing',
      };
    case 'downgrade_scheduled':
      return {
        heading: 'Plan change scheduled',
        body: `The ${plan} plan stays in place until ${until}; then the ${sub?.pending_name ?? 'new'} plan starts and is charged to the saved card.`,
        action: 'See billing',
      };
    default: {
      const [, limit, level] = notice.split(':');
      const what = limit === 'contacts' ? 'contacts' : 'emails for this month';
      return level === '100'
        ? {
            heading: `Plan limit reached: ${what}`,
            body: `Your organisation has used all the ${what} your plan allows. ${limit === 'contacts' ? 'New contacts are refused' : 'Sending is paused'} until you upgrade${limit === 'contacts' ? ' or delete contacts' : ' or the month ends'}.`,
            action: 'Upgrade',
          }
        : {
            heading: `80% of your ${what} used`,
            body: `Your organisation has used 80% of the ${what} its plan allows.`,
            action: 'See usage',
          };
    }
  }
}
