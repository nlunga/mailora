import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  DeliverabilityOverview,
  DeliverabilitySettings,
  SendingDomain,
} from '@mailora/shared';
import { api } from '../../lib/api';
import { useSession } from '../auth/session';

function useOrgKey() {
  return useSession().activeOrganisation?.id;
}

/** Refresh every few seconds while any shown domain is waiting for its check. */
const whileChecking = (domains: SendingDomain[] | undefined) =>
  domains?.some((d) => d.checking) ? 3000 : false;

export function useDeliverability() {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: ['organisation', orgId, 'deliverability', 'overview'],
    queryFn: () => api<DeliverabilityOverview>('/api/deliverability'),
    enabled: Boolean(orgId),
  });
}

export function useSendingDomains() {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: ['organisation', orgId, 'deliverability', 'domains'],
    queryFn: () => api<{ domains: SendingDomain[] }>('/api/sending-domains').then((r) => r.domains),
    enabled: Boolean(orgId),
    refetchInterval: (q) => whileChecking(q.state.data),
  });
}

export function useSendingDomain(id: string | undefined) {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: ['organisation', orgId, 'deliverability', 'domain', id],
    queryFn: () => api<SendingDomain>(`/api/sending-domains/${id}`),
    enabled: Boolean(orgId && id),
    refetchInterval: (q) => whileChecking(q.state.data ? [q.state.data] : undefined),
  });
}

function useDomainMutation<TInput, TResult>(fn: (input: TInput) => Promise<TResult>) {
  const queryClient = useQueryClient();
  const orgId = useOrgKey();
  return useMutation({
    mutationFn: fn,
    // Settled, not only on success: a refusal (409) often means the page is out of date.
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ['organisation', orgId, 'deliverability'] }),
  });
}

export function useAddDomain() {
  return useDomainMutation((domain: string) =>
    api<SendingDomain>('/api/sending-domains', { method: 'POST', body: { domain } }),
  );
}

export function useCheckDomain() {
  return useDomainMutation((id: string) =>
    api<SendingDomain>(`/api/sending-domains/${id}/check`, { method: 'POST' }),
  );
}

export function useDeleteDomain() {
  return useDomainMutation((id: string) =>
    api<void>(`/api/sending-domains/${id}`, { method: 'DELETE' }),
  );
}

/** DKIM key rotation (ADR-0035): start one, or cancel one not yet switched. */
export function useStartDkimRotation() {
  return useDomainMutation((id: string) =>
    api<SendingDomain>(`/api/sending-domains/${id}/dkim-rotation`, { method: 'POST' }),
  );
}

export function useCancelDkimRotation() {
  return useDomainMutation((id: string) =>
    api<SendingDomain>(`/api/sending-domains/${id}/dkim-rotation`, { method: 'DELETE' }),
  );
}

/** The custom tracking domain (ADR-0037): set `<label>.<domain>`, or go back to Mailora's own. */
export function useSetTrackingHost() {
  return useDomainMutation(({ id, label }: { id: string; label: string }) =>
    api<SendingDomain>(`/api/sending-domains/${id}/tracking-host`, {
      method: 'PUT',
      body: { label },
    }),
  );
}

export function useRemoveTrackingHost() {
  return useDomainMutation((id: string) =>
    api<SendingDomain>(`/api/sending-domains/${id}/tracking-host`, { method: 'DELETE' }),
  );
}

/** Deliverability settings (ADR-0030). */
export function useUpdateDeliverabilitySettings() {
  return useDomainMutation((settings: DeliverabilitySettings) =>
    api<void>('/api/deliverability/settings', { method: 'PATCH', body: settings }),
  );
}
