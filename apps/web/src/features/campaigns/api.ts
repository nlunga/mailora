import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CampaignCheck,
  CampaignCreateInput,
  CampaignDetail,
  CampaignRecipientPage,
  CampaignScheduleInput,
  CampaignSummary,
  CampaignTestSent,
  CampaignUpdateInput,
  RecipientLogQuery,
  UnsubscribeInfo,
} from '@mailora/shared';
import { api } from '../../lib/api';
import { useSession } from '../auth/session';
import { retryWhileRendering } from '../designs/api';

function useOrgKey() {
  return useSession().activeOrganisation?.id;
}

export function useCampaigns(archived = false) {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: ['organisation', orgId, 'campaigns', 'list', archived],
    queryFn: () =>
      api<{ campaigns: CampaignSummary[] }>(`/api/campaigns?archived=${archived}`).then(
        (r) => r.campaigns,
      ),
    enabled: Boolean(orgId),
  });
}

export function useCampaign(id: string | undefined) {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: ['organisation', orgId, 'campaigns', 'detail', id],
    queryFn: () => api<CampaignDetail>(`/api/campaigns/${id}`),
    enabled: Boolean(orgId && id),
    // Due now (the worker is about to queue it) or being sent: keep it fresh.
    refetchInterval: (query) => {
      const c = query.state.data;
      // A live transactional email (ADR-0028) sends for as long as it runs:
      // its counts are refreshed less often.
      if (c?.kind === 'transactional' && c.status === 'sending') return 30_000;
      if (c?.status === 'queued' || c?.status === 'sending') return 4000;
      return c?.status === 'scheduled' && c.scheduledAt && Date.parse(c.scheduledAt) <= Date.now()
        ? 3000
        : false;
    },
  });
}

/** Checks and the recipient count, as the data stands now (never cached for long). */
/** Pre-send checks; `enabled` is false once the campaign can no longer be sent. */
export function useCampaignCheck(id: string | undefined, enabled = true) {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: ['organisation', orgId, 'campaigns', 'check', id],
    queryFn: () => api<CampaignCheck>(`/api/campaigns/${id}/check`),
    enabled: enabled && Boolean(orgId && id),
    staleTime: 0,
  });
}

function useCampaignMutation<TInput, TResult = unknown>(fn: (input: TInput) => Promise<TResult>) {
  const queryClient = useQueryClient();
  const orgId = useOrgKey();
  return useMutation({
    mutationFn: fn,
    // On failure too: a refusal (recipients changed, campaign no longer a
    // draft) means what the page shows is out of date (AUD-142).
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ['organisation', orgId, 'campaigns'] }),
  });
}

export const useCreateCampaign = () =>
  useCampaignMutation((input: CampaignCreateInput) =>
    api<{ id: string }>('/api/campaigns', { method: 'POST', body: input }),
  );

export const useUpdateCampaign = (id: string) =>
  useCampaignMutation((input: CampaignUpdateInput) =>
    api(`/api/campaigns/${id}`, { method: 'PATCH', body: input }),
  );

export const useDeleteCampaign = () =>
  useCampaignMutation((id: string) => api(`/api/campaigns/${id}`, { method: 'DELETE' }));

export const useDuplicateCampaign = () =>
  useCampaignMutation((id: string) =>
    api<{ id: string }>(`/api/campaigns/${id}/duplicate`, { method: 'POST', body: {} }),
  );

export const useCampaignAction = () =>
  useCampaignMutation(
    ({
      id,
      action,
    }: {
      id: string;
      action: 'archive' | 'unarchive' | 'unschedule' | 'cancel' | 'pause' | 'resume' | 'start';
    }) => api(`/api/campaigns/${id}/${action}`, { method: 'POST', body: {} }),
  );

/** Choose an A/B test's winner now (ADR-0027). */
export const useChooseAbWinner = (id: string) =>
  useCampaignMutation((version: number) =>
    api(`/api/campaigns/${id}/ab-winner`, { method: 'POST', body: { version } }),
  );

export const useScheduleCampaign = (id: string) =>
  useCampaignMutation((input: CampaignScheduleInput) =>
    api<{ status: 'scheduled'; scheduledAt: string }>(`/api/campaigns/${id}/schedule`, {
      method: 'POST',
      body: input,
    }),
  );

/** What a test is made from: a campaign's email, or a saved design or template. */
export type TestSource = { type: 'campaign' | 'design'; id: string };

/** `beforeSend` runs first, e.g. to save the latest changes; if it rejects, nothing is sent. */
export const useSendTest = (source: TestSource, beforeSend?: () => Promise<unknown>) =>
  useMutation({
    mutationFn: async (userIds: string[]) => {
      await beforeSend?.();
      // The builder's preview may be rendering at the same moment.
      return retryWhileRendering(() =>
        api<CampaignTestSent>(
          `/api/${source.type === 'campaign' ? 'campaigns' : 'designs'}/${source.id}/test`,
          { method: 'POST', body: { userIds } },
        ),
      );
    },
  });

/** The delivery log, a page at a time (keyset paging by recipient id). */
export function useCampaignRecipients(
  id: string,
  status: RecipientLogQuery['status'],
  live: boolean,
) {
  const orgId = useOrgKey();
  return useInfiniteQuery({
    queryKey: ['organisation', orgId, 'campaigns', 'recipients', id, status ?? 'all'],
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams();
      if (status) params.set('status', status);
      if (pageParam !== null) params.set('after', String(pageParam));
      const qs = params.toString();
      return api<CampaignRecipientPage>(`/api/campaigns/${id}/recipients${qs ? `?${qs}` : ''}`);
    },
    initialPageParam: null as number | null,
    getNextPageParam: (last) => last.next,
    enabled: Boolean(orgId),
    refetchInterval: live ? 10_000 : false,
  });
}

/** Public unsubscribe page: what the link does. */
export function useUnsubscribeInfo(token: string) {
  return useQuery({
    queryKey: ['unsubscribe', token],
    queryFn: () => api<UnsubscribeInfo>(`/api/unsubscribe/${encodeURIComponent(token)}`),
    retry: false,
  });
}

export function useUnsubscribe(token: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api<{ unsubscribed: true }>(`/api/unsubscribe/${encodeURIComponent(token)}`, {
        method: 'POST',
        body: {},
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['unsubscribe', token] }),
  });
}
