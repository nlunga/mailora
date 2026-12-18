import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CreateInvitationInput,
  InvitationSummary,
  MemberSummary,
  OrganisationRole,
} from '@mailora/shared';
import { api } from '../../lib/api';
import { meQueryKey } from '../auth/session';

const membersKey = (orgId: string | undefined) => ['organisation', orgId, 'members'] as const;
const invitationsKey = (orgId: string | undefined) =>
  ['organisation', orgId, 'invitations'] as const;

/** Members, 100 per page, ordered by name (AUD-011). */
export function useMembers(orgId: string | undefined) {
  return useInfiniteQuery({
    queryKey: membersKey(orgId),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      api<{ members: MemberSummary[]; nextCursor: string | null }>(
        `/api/organisation/members${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ''}`,
      ),
    getNextPageParam: (last) => last.nextCursor,
    select: (data) => ({
      members: data.pages.flatMap((p) => p.members),
    }),
    enabled: Boolean(orgId),
  });
}

export function useInvitations(orgId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: invitationsKey(orgId),
    queryFn: () =>
      api<{ invitations: InvitationSummary[] }>('/api/organisation/invitations').then(
        (r) => r.invitations,
      ),
    enabled: Boolean(orgId) && enabled,
  });
}

function useTeamMutation<T>(orgId: string | undefined, fn: (input: T) => Promise<unknown>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: membersKey(orgId) }),
        queryClient.invalidateQueries({ queryKey: invitationsKey(orgId) }),
      ]),
  });
}

export const useInvite = (orgId: string | undefined) =>
  useTeamMutation(orgId, (input: CreateInvitationInput) =>
    api<{ id: string }>('/api/organisation/invitations', { method: 'POST', body: input }),
  );

export const useResendInvitation = (orgId: string | undefined) =>
  useTeamMutation(orgId, (id: string) =>
    api(`/api/organisation/invitations/${id}/resend`, { method: 'POST' }),
  );

export const useRevokeInvitation = (orgId: string | undefined) =>
  useTeamMutation(orgId, (id: string) =>
    api(`/api/organisation/invitations/${id}`, { method: 'DELETE' }),
  );

export const useChangeRole = (orgId: string | undefined) =>
  useTeamMutation(orgId, (input: { userId: string; role: OrganisationRole }) =>
    api(`/api/organisation/members/${input.userId}`, {
      method: 'PATCH',
      body: { role: input.role },
    }),
  );

export const useRemoveMember = (orgId: string | undefined) =>
  useTeamMutation(orgId, (userId: string) =>
    api(`/api/organisation/members/${userId}`, { method: 'DELETE' }),
  );

/** Leaving changes what the user can access, so the session is re-read. */
export function useLeaveOrganisation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) =>
      api(`/api/organisation/members/${userId}`, { method: 'DELETE' }),
    onSuccess: async () => {
      queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== meQueryKey[0] });
      await queryClient.invalidateQueries({ queryKey: meQueryKey });
    },
  });
}
