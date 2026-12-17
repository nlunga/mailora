import { z } from 'zod';
import { organisationNameSchema } from './auth.js';

export const createOrganisationSchema = z.object({ name: organisationNameSchema });
export type CreateOrganisationInput = z.infer<typeof createOrganisationSchema>;

export const switchOrganisationSchema = z.object({ organisationId: z.uuid() });
export type SwitchOrganisationInput = z.infer<typeof switchOrganisationSchema>;
