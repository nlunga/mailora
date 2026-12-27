import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ContactEventPage,
  AudienceInput,
  AudienceSummary,
  BulkContactAction,
  ContactCreateInput,
  ContactDetail,
  ContactSummary,
  ContactUpdateInput,
  CustomFieldCreateInput,
  CustomFieldSummary,
  Page,
  SubscriberState,
  SubscriptionStatus,
  TagSummary,
} from '@mailora/shared';
import { api } from '../../lib/api';
import { useSession } from '../auth/session';

/** All contact data is cached per organisation, so a switch never shows stale tenants. */
function useOrgKey() {
  return useSession().activeOrganisation?.id;
}

export interface ContactFilters {
  search: string;
  audienceId: string;
  tagId: string;
  segmentId: string;
  state: SubscriberState | '';
}

export function useContacts(filters: ContactFilters) {
  const orgId = useOrgKey();
  return useInfiniteQuery({
    queryKey: ['organisation', orgId, 'contacts', 'list', filters],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams();
      if (filters.search) params.set('search', filters.search);
      if (filters.audienceId) params.set('audienceId', filters.audienceId);
      if (filters.tagId) params.set('tagId', filters.tagId);
      if (filters.segmentId) params.set('segmentId', filters.segmentId);
      if (filters.state) params.set('state', filters.state);
      if (pageParam) params.set('cursor', pageParam);
      const qs = params.toString();
      return api<Page<ContactSummary>>(`/api/contacts${qs ? `?${qs}` : ''}`);
    },
    getNextPageParam: (last) => last.nextCursor,
    enabled: Boolean(orgId),
  });
}

export function useContact(id: string) {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: ['organisation', orgId, 'contacts', 'detail', id],
    queryFn: () => api<ContactDetail>(`/api/contacts/${id}`),
    enabled: Boolean(orgId),
  });
}

/**
 * Older history after the detail's first page (AUD-055), loaded only when
 * asked for: `start` is the detail's `eventsNext`.
 */
export function useOlderContactEvents(id: string, start: number | null, enabled: boolean) {
  const orgId = useOrgKey();
  return useInfiniteQuery({
    queryKey: ['organisation', orgId, 'contacts', 'detail', id, 'events', start],
    queryFn: ({ pageParam }) =>
      api<ContactEventPage>(`/api/contacts/${id}/events?before=${pageParam}`),
    initialPageParam: start ?? 0,
    getNextPageParam: (last) => last.next ?? undefined,
    enabled: Boolean(orgId) && enabled && start !== null,
  });
}

export function useAudiences() {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: ['organisation', orgId, 'audiences'],
    queryFn: () => api<{ audiences: AudienceSummary[] }>('/api/audiences').then((r) => r.audiences),
    enabled: Boolean(orgId),
  });
}

export function useTags() {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: ['organisation', orgId, 'tags'],
    queryFn: () => api<{ tags: TagSummary[] }>('/api/tags').then((r) => r.tags),
    enabled: Boolean(orgId),
  });
}

export function useCustomFields() {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: ['organisation', orgId, 'custom-fields'],
    queryFn: () =>
      api<{ fields: CustomFieldSummary[] }>('/api/custom-fields').then((r) => r.fields),
    enabled: Boolean(orgId),
  });
}

/**
 * Mutations refresh everything contact-related for the organisation: lists,
 * details, audience counts and tag counts all depend on each other.
 */
function useContactMutation<TInput, TResult = unknown>(fn: (input: TInput) => Promise<TResult>) {
  const queryClient = useQueryClient();
  const orgId = useOrgKey();
  return useMutation({
    mutationFn: fn,
    onSuccess: () =>
      queryClient.invalidateQueries({
        predicate: (q) =>
          q.queryKey[0] === 'organisation' &&
          q.queryKey[1] === orgId &&
          // Segments too: their problems and counts follow tags, fields and audiences.
          ['contacts', 'audiences', 'tags', 'custom-fields', 'segments'].includes(
            String(q.queryKey[2]),
          ),
      }),
  });
}

export const useCreateContact = () =>
  useContactMutation((input: ContactCreateInput) =>
    api<{ id: string }>('/api/contacts', { method: 'POST', body: input }),
  );

export const useUpdateContact = (id: string) =>
  useContactMutation((input: ContactUpdateInput) =>
    api(`/api/contacts/${id}`, { method: 'PATCH', body: input }),
  );

export const useDeleteContact = () =>
  useContactMutation((id: string) => api(`/api/contacts/${id}`, { method: 'DELETE' }));

export const useSetSubscription = (contactId: string) =>
  useContactMutation(
    (input: { audienceId: string; status: SubscriptionStatus; consentAttested?: boolean }) =>
      api(`/api/contacts/${contactId}/subscriptions/${input.audienceId}`, {
        method: 'PUT',
        body: { status: input.status, consentAttested: input.consentAttested ?? false },
      }),
  );

export const useRemoveSubscription = (contactId: string) =>
  useContactMutation((audienceId: string) =>
    api(`/api/contacts/${contactId}/subscriptions/${audienceId}`, { method: 'DELETE' }),
  );

export const useSetContactTags = (contactId: string) =>
  useContactMutation((tagIds: string[]) =>
    api(`/api/contacts/${contactId}/tags`, { method: 'PUT', body: { tagIds } }),
  );

export const useSuppression = (contactId: string) =>
  useContactMutation((input: { suppress: boolean; reason?: string }) =>
    api(`/api/contacts/${contactId}/${input.suppress ? 'suppress' : 'unsuppress'}`, {
      method: 'POST',
      body: input.suppress ? { reason: input.reason || null } : {},
    }),
  );

export const useBulkAction = () =>
  useContactMutation((input: BulkContactAction) =>
    api<{ affected: number; skipped: number }>('/api/contacts/bulk', {
      method: 'POST',
      body: input,
    }),
  );

export const useCreateAudience = () =>
  useContactMutation((input: AudienceInput) =>
    api<{ id: string }>('/api/audiences', { method: 'POST', body: input }),
  );

export const useUpdateAudience = () =>
  useContactMutation((input: AudienceInput & { id: string }) => {
    const { id, ...body } = input;
    return api(`/api/audiences/${id}`, { method: 'PATCH', body });
  });

export const useDeleteAudience = () =>
  useContactMutation((id: string) => api(`/api/audiences/${id}`, { method: 'DELETE' }));

export const useCreateTag = () =>
  useContactMutation((name: string) =>
    api<{ id: string }>('/api/tags', { method: 'POST', body: { name } }),
  );

export const useRenameTag = () =>
  useContactMutation((input: { id: string; name: string }) =>
    api(`/api/tags/${input.id}`, { method: 'PATCH', body: { name: input.name } }),
  );

export const useDeleteTag = () =>
  useContactMutation((id: string) => api(`/api/tags/${id}`, { method: 'DELETE' }));

export const useCreateCustomField = () =>
  useContactMutation((input: CustomFieldCreateInput) =>
    api<{ id: string }>('/api/custom-fields', { method: 'POST', body: input }),
  );

export const useDeleteCustomField = () =>
  useContactMutation((id: string) => api(`/api/custom-fields/${id}`, { method: 'DELETE' }));
