import { z } from 'zod';
import { ORGANISATION_ROLES } from '../permissions.js';
import {
  PASSWORD_MAX_LENGTH,
  emailSchema,
  organisationNameSchema,
  passwordSchema,
  personNameSchema,
} from './auth.js';

/** Emailed one-time tokens are 43-character base64url strings; allow some slack. */
export const tokenSchema = z
  .string()
  .trim()
  .min(20, 'This link is incomplete')
  .max(200, 'This link is invalid')
  .regex(/^[A-Za-z0-9_-]+$/, 'This link is invalid');

export const verifyEmailSchema = z.object({ token: tokenSchema });

export const passwordResetRequestSchema = z.object({ email: emailSchema });
export type PasswordResetRequestInput = z.infer<typeof passwordResetRequestSchema>;

export const passwordResetConfirmSchema = z.object({
  token: tokenSchema,
  password: passwordSchema,
});
export type PasswordResetConfirmInput = z.infer<typeof passwordResetConfirmSchema>;

export const organisationRoleSchema = z.enum(ORGANISATION_ROLES, 'Choose a role');

export const createInvitationSchema = z.object({
  email: emailSchema,
  role: organisationRoleSchema,
});
export type CreateInvitationInput = z.infer<typeof createInvitationSchema>;

export const updateMemberRoleSchema = z.object({ role: organisationRoleSchema });

export const invitationTokenSchema = z.object({ token: tokenSchema });

export const acceptInvitationNewAccountSchema = z.object({
  token: tokenSchema,
  name: personNameSchema,
  password: passwordSchema,
});
export type AcceptInvitationNewAccountInput = z.infer<typeof acceptInvitationNewAccountSchema>;

/** The current password, to confirm a sensitive change: no length policy (as at sign-in). */
const currentPasswordSchema = z
  .string()
  .min(1, 'Enter your current password')
  .max(PASSWORD_MAX_LENGTH);

/** Account settings (slice 22a, AUD-362). */
export const updateProfileSchema = z.object({ name: personNameSchema });
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

export const changePasswordSchema = z
  .object({ currentPassword: currentPasswordSchema, newPassword: passwordSchema })
  .refine((v) => v.newPassword !== v.currentPassword, {
    message: 'Choose a password different from the current one',
    path: ['newPassword'],
  });
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

export const changeEmailSchema = z.object({
  email: emailSchema,
  currentPassword: currentPasswordSchema,
});
export type ChangeEmailInput = z.infer<typeof changeEmailSchema>;

export const confirmEmailChangeSchema = z.object({ token: tokenSchema });

/**
 * Names the organisation meant, so a page left open after switching organisation
 * in another tab cannot rename the wrong one.
 */
export const renameOrganisationSchema = z.object({
  organisationId: z.uuid('Choose an organisation'),
  name: organisationNameSchema,
});
export type RenameOrganisationInput = z.infer<typeof renameOrganisationSchema>;

/** Whether every member must use two-factor sign-in (AUD-400). */
export const organisationSecuritySchema = z.object({
  organisationId: z.uuid('Choose an organisation'),
  requireMfa: z.boolean(),
});
export type OrganisationSecurityInput = z.infer<typeof organisationSecuritySchema>;

/**
 * Two-factor sign-in (slice 22b). A code is six digits from the authenticator
 * app or a ten-character recovery code; spaces and dashes are ignored.
 */
export const mfaCodeSchema = z
  .string('Enter the code')
  .trim()
  .min(1, 'Enter the code')
  .max(32, 'Enter the code from your app or a recovery code');

export const mfaSignInSchema = z.object({ code: mfaCodeSchema });
export const mfaSetupSchema = z.object({ currentPassword: currentPasswordSchema });
export const mfaEnableSchema = z.object({ code: mfaCodeSchema });
export const mfaDisableSchema = z.object({
  currentPassword: currentPasswordSchema,
  code: mfaCodeSchema,
});
export const mfaRecoveryCodesSchema = z.object({ code: mfaCodeSchema });
