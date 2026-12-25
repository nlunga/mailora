import { and, eq, isNull, sql } from 'drizzle-orm';
import { FORM_LIMITS, ROLE_LABELS } from '@mailora/shared';
import type { Database } from '../db/client.js';
import { invitations, organisations, users } from '../db/schema/index.js';
import { withTenant } from '../db/tenant.js';
import type { Mailer } from '../mail/mailer.js';
import {
  formConfirmationTemplate,
  invitationTemplate,
  passwordChangedTemplate,
  passwordResetTemplate,
  verifyEmailTemplate,
  type RenderedEmail,
} from '../mail/templates.js';
import { hashToken } from '../modules/auth/sessions.js';
import {
  INVITATION_TTL_MS,
  TOKEN_TTL_MS,
  issueUserToken,
  newRawToken,
} from '../modules/auth/tokens.js';
import type { PlatformEmailJob } from './queue.js';

export interface PlatformEmailDeps {
  db: Database;
  mailer: Mailer;
  appOrigin: string;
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
        }),
      );
  }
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
    const detail = cause as { code?: unknown; responseCode?: unknown };
    const code = typeof detail?.code === 'string' ? detail.code : undefined;
    const responseCode = typeof detail?.responseCode === 'number' ? detail.responseCode : undefined;
    super(`Email delivery failed (${code ?? 'unknown'}${responseCode ? ` ${responseCode}` : ''})`);
    this.name = 'EmailDeliveryError';
    this.code = code;
    this.responseCode = responseCode;
  }
}
