import type { z } from 'zod';
import { ApiError } from './api';

export type FieldErrors = Record<string, string | undefined>;

/** First message per field from a failed client-side zod parse. */
export function zodFieldErrors(error: z.ZodError): FieldErrors {
  const out: FieldErrors = {};
  for (const issue of error.issues) {
    const key = String(issue.path[0] ?? '');
    if (key && !out[key]) out[key] = issue.message;
  }
  return out;
}

/** Field errors and a form-level message from an API error. */
export function apiErrorState(error: unknown): { fields: FieldErrors; message: string | null } {
  if (error instanceof ApiError) {
    const fields: FieldErrors = {};
    for (const [key, messages] of Object.entries(error.fieldErrors)) fields[key] = messages[0];
    const hasFields = Object.keys(fields).length > 0;
    return { fields, message: hasFields ? null : error.message };
  }
  return { fields: {}, message: 'Something went wrong. Please try again.' };
}
