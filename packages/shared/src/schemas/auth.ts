import { z } from 'zod';

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, 'Email address is too long')
  .pipe(z.email('Enter a valid email address'));

export const passwordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `Use at least ${PASSWORD_MIN_LENGTH} characters`)
  .max(PASSWORD_MAX_LENGTH, `Use at most ${PASSWORD_MAX_LENGTH} characters`);

/** Names appear in email subjects and bodies: no line breaks or control characters. */
export const NO_CONTROL_CHARACTERS = /^[^\p{Cc}\p{Zl}\p{Zp}]*$/u;

export const personNameSchema = z
  .string()
  .trim()
  .min(1, 'Enter your name')
  .max(120, 'Name is too long')
  .regex(NO_CONTROL_CHARACTERS, 'Use letters, numbers and punctuation only');

export const organisationNameSchema = z
  .string()
  .trim()
  .min(2, 'Use at least 2 characters')
  .max(120, 'Organisation name is too long')
  .regex(NO_CONTROL_CHARACTERS, 'Use letters, numbers and punctuation only');

export const registerSchema = z.object({
  name: personNameSchema,
  email: emailSchema,
  password: passwordSchema,
  organisationName: organisationNameSchema,
});
export type RegisterInput = z.infer<typeof registerSchema>;

export const loginSchema = z.object({
  email: emailSchema,
  // Do not apply the length policy at login: it would leak policy details and
  // lock out accounts created under an older policy. Cap length to bound hashing cost.
  password: z.string().min(1, 'Enter your password').max(PASSWORD_MAX_LENGTH),
});
export type LoginInput = z.infer<typeof loginSchema>;
