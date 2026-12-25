import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ApiKeyCreateInput,
  ApiKeyCreated,
  ApiKeySummary,
  ApiRequestLogEntry,
  Page,
  WebhookDeliveryDetail,
  WebhookDeliverySummary,
  WebhookEndpointInput,
  WebhookEndpointSecret,
  WebhookEndpointSummary,
} from '@mailora/shared';
import { api } from '../../lib/api';
import { useSession } from '../auth/session';

function useOrgKey() {
  return useSession().activeOrganisation?.id;
}

const key = (orgId: string | undefined, ...rest: unknown[]) => [
  'organisation',
  orgId,
  'integrations',
  ...rest,
];

export function useApiKeys() {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: key(orgId, 'keys'),
    queryFn: () => api<ApiKeySummary[]>('/api/integrations/api-keys'),
    enabled: Boolean(orgId),
  });
}

export function useApiLogs(errorsOnly: boolean) {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: key(orgId, 'logs', errorsOnly),
    queryFn: () =>
      api<Page<ApiRequestLogEntry>>(
        `/api/integrations/api-logs?limit=50${errorsOnly ? '&errorsOnly=1' : ''}`,
      ),
    enabled: Boolean(orgId),
  });
}

export function useWebhooks() {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: key(orgId, 'webhooks'),
    queryFn: () => api<WebhookEndpointSummary[]>('/api/integrations/webhooks'),
    enabled: Boolean(orgId),
  });
}

export function useDeliveries(endpointId: string | undefined) {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: key(orgId, 'deliveries', endpointId),
    queryFn: () =>
      api<Page<WebhookDeliverySummary>>(
        `/api/integrations/webhooks/${endpointId}/deliveries?limit=50`,
      ),
    enabled: Boolean(orgId && endpointId),
    // Pending deliveries change as the worker sends them.
    refetchInterval: (q) =>
      q.state.data?.items.some((d) => d.status === 'pending') ? 5000 : false,
  });
}

export function useDelivery(endpointId: string, deliveryId: number | null) {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: key(orgId, 'delivery', endpointId, deliveryId),
    queryFn: () =>
      api<WebhookDeliveryDetail>(
        `/api/integrations/webhooks/${endpointId}/deliveries/${deliveryId}`,
      ),
    enabled: Boolean(orgId && deliveryId),
  });
}

function useIntegrationMutation<TInput, TResult = unknown>(
  fn: (input: TInput) => Promise<TResult>,
) {
  const queryClient = useQueryClient();
  const orgId = useOrgKey();
  return useMutation({
    mutationFn: fn,
    onSettled: () => queryClient.invalidateQueries({ queryKey: key(orgId) }),
  });
}

export const useCreateApiKey = () =>
  useIntegrationMutation((input: ApiKeyCreateInput) =>
    api<ApiKeyCreated>('/api/integrations/api-keys', { method: 'POST', body: input }),
  );

export const useRevokeApiKey = () =>
  useIntegrationMutation((id: string) =>
    api<ApiKeySummary>(`/api/integrations/api-keys/${id}/revoke`, { method: 'POST' }),
  );

export const useCreateWebhook = () =>
  useIntegrationMutation((input: WebhookEndpointInput) =>
    api<WebhookEndpointSecret>('/api/integrations/webhooks', { method: 'POST', body: input }),
  );

export const useUpdateWebhook = (id: string) =>
  useIntegrationMutation((input: WebhookEndpointInput) =>
    api<WebhookEndpointSummary>(`/api/integrations/webhooks/${id}`, { method: 'PUT', body: input }),
  );

export const useWebhookAction = (id: string) =>
  useIntegrationMutation(
    (action: 'enable' | 'disable' | 'test' | 'rotate-secret' | 'delete'): Promise<unknown> =>
      action === 'delete'
        ? api<void>(`/api/integrations/webhooks/${id}`, { method: 'DELETE' })
        : api<WebhookEndpointSecret | WebhookEndpointSummary | WebhookDeliverySummary>(
            `/api/integrations/webhooks/${id}/${action}`,
            { method: 'POST' },
          ),
  );

export const useResendDelivery = (endpointId: string) =>
  useIntegrationMutation((deliveryId: number) =>
    api<WebhookDeliverySummary>(
      `/api/integrations/webhooks/${endpointId}/deliveries/${deliveryId}/resend`,
      { method: 'POST' },
    ),
  );
