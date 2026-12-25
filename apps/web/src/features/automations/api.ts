import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AutomationCreateInput,
  AutomationDetail,
  AutomationEmail,
  AutomationRunPage,
  AutomationRunStatus,
  AutomationRunStep,
  AutomationSummary,
  AutomationUpdateInput,
  CampaignTestSent,
} from '@mailora/shared';
import { api } from '../../lib/api';
import { useSession } from '../auth/session';

function useOrgKey() {
  return useSession().activeOrganisation?.id;
}

export function useAutomations() {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: ['organisation', orgId, 'automations', 'list'],
    queryFn: () => api<AutomationSummary[]>('/api/automations'),
    enabled: Boolean(orgId),
  });
}

export function useAutomation(id: string | undefined) {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: ['organisation', orgId, 'automations', 'detail', id],
    queryFn: () => api<AutomationDetail>(`/api/automations/${id}`),
    enabled: Boolean(orgId && id),
    // Contacts move through an active automation: keep the counts fresh.
    refetchInterval: (q) => (q.state.data?.status === 'active' ? 15_000 : false),
  });
}

function useAutomationMutation<TInput, TResult = unknown>(fn: (input: TInput) => Promise<TResult>) {
  const queryClient = useQueryClient();
  const orgId = useOrgKey();
  return useMutation({
    mutationFn: fn,
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ['organisation', orgId, 'automations'] }),
  });
}

export const useCreateAutomation = () =>
  useAutomationMutation((input: AutomationCreateInput) =>
    api<{ id: string }>('/api/automations', { method: 'POST', body: input }),
  );

export const useSaveAutomation = (id: string) =>
  useAutomationMutation((input: AutomationUpdateInput) =>
    api<{ revision: number }>(`/api/automations/${id}`, { method: 'PATCH', body: input }),
  );

export const useAutomationAction = (id: string) =>
  useAutomationMutation((action: 'publish' | 'pause' | 'resume') =>
    api<AutomationDetail>(`/api/automations/${id}/${action}`, { method: 'POST' }),
  );

export const useDeleteAutomation = () =>
  useAutomationMutation((id: string) => api(`/api/automations/${id}`, { method: 'DELETE' }));

export const useCreateEmail = (id: string) =>
  useAutomationMutation(() =>
    api<AutomationEmail>(`/api/automations/${id}/emails`, { method: 'POST', body: {} }),
  );

export type EmailSettings = Partial<
  Pick<
    AutomationEmail,
    | 'name'
    | 'subject'
    | 'preheader'
    | 'fromName'
    | 'fromEmail'
    | 'replyTo'
    | 'trackOpens'
    | 'trackClicks'
  >
>;

export const useUpdateEmail = (id: string) =>
  useAutomationMutation(({ campaignId, ...body }: EmailSettings & { campaignId: string }) =>
    api(`/api/automations/${id}/emails/${campaignId}`, { method: 'PATCH', body }),
  );

export const useReviseEmail = (id: string) =>
  useAutomationMutation((campaignId: string) =>
    api<AutomationEmail>(`/api/automations/${id}/emails/${campaignId}/revise`, { method: 'POST' }),
  );

export const useSendEmailTest = () =>
  useMutation({
    mutationFn: ({ campaignId, userIds }: { campaignId: string; userIds: string[] }) =>
      api<CampaignTestSent>(`/api/campaigns/${campaignId}/test`, {
        method: 'POST',
        body: { userIds },
      }),
  });

/** Execution history, newest first, a page at a time. */
export function useRuns(id: string, status: AutomationRunStatus | undefined) {
  const orgId = useOrgKey();
  return useInfiniteQuery({
    queryKey: ['organisation', orgId, 'automations', 'runs', id, status],
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams();
      if (status) params.set('status', status);
      if (pageParam) params.set('before', String(pageParam));
      const q = params.toString();
      return api<AutomationRunPage>(`/api/automations/${id}/runs${q ? `?${q}` : ''}`);
    },
    initialPageParam: null as number | null,
    getNextPageParam: (last) => last.next,
    enabled: Boolean(orgId),
  });
}

export function useRunSteps(id: string, runId: number | null) {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: ['organisation', orgId, 'automations', 'run-steps', id, runId],
    queryFn: () => api<AutomationRunStep[]>(`/api/automations/${id}/runs/${runId}/steps`),
    enabled: Boolean(orgId && runId),
  });
}

export const useRunAction = (id: string) =>
  useAutomationMutation(({ runId, action }: { runId: number; action: 'retry' | 'cancel' }) =>
    api(`/api/automations/${id}/runs/${runId}/${action}`, { method: 'POST' }),
  );

export const useWebhookSecret = (id: string) =>
  useMutation({
    mutationFn: (rotate: boolean) =>
      api<{ secret: string }>(`/api/automations/${id}/webhook-secret${rotate ? '/rotate' : ''}`, {
        method: rotate ? 'POST' : 'GET',
      }),
  });
