import { z } from 'zod';
import { ORGANISATION_ROLES } from '../permissions.js';
import { emailSchema, passwordSchema, personNameSchema } from './auth.js';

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
