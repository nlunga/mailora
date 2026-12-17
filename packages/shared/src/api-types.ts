import type { OrganisationRole, Permission } from './permissions.js';

/** Response contracts shared by the API and the web client. */

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    fieldErrors?: Record<string, string[]>;
  };
}

export interface OrganisationSummary {
  id: string;
  name: string;
  slug: string;
  role: OrganisationRole;
}

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
}

export interface MeResponse {
  user: SessionUser;
  organisations: OrganisationSummary[];
  activeOrganisation: (OrganisationSummary & { permissions: Permission[] }) | null;
}

export interface MemberSummary {
  userId: string;
  name: string;
  email: string;
  role: OrganisationRole;
  joinedAt: string;
}
