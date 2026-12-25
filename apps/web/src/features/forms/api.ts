import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { FormDetail, FormInput, FormStats, FormSummary } from '@mailora/shared';
import { api } from '../../lib/api';
import { useSession } from '../auth/session';

function useOrgKey() {
  return useSession().activeOrganisation?.id;
}

export function useForms() {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: ['organisation', orgId, 'forms', 'list'],
    queryFn: () => api<FormSummary[]>('/api/forms'),
    enabled: Boolean(orgId),
  });
}

export function useForm(id: string | undefined) {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: ['organisation', orgId, 'forms', 'detail', id],
    queryFn: () => api<FormDetail>(`/api/forms/${id}`),
    enabled: Boolean(orgId && id),
  });
}

export function useFormStats(id: string | undefined, days = 30) {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: ['organisation', orgId, 'forms', 'stats', id, days],
    queryFn: () => api<FormStats>(`/api/forms/${id}/stats?days=${days}`),
    enabled: Boolean(orgId && id),
  });
}

function useFormMutation<TInput, TResult = unknown>(fn: (input: TInput) => Promise<TResult>) {
  const queryClient = useQueryClient();
  const orgId = useOrgKey();
  return useMutation({
    mutationFn: fn,
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['organisation', orgId, 'forms'] }),
  });
}

export const useCreateForm = () =>
  useFormMutation((input: FormInput) =>
    api<{ id: string }>('/api/forms', { method: 'POST', body: input }),
  );

export const useSaveForm = (id: string) =>
  useFormMutation((input: { form: FormInput; revision: number }) =>
    api<FormDetail>(`/api/forms/${id}`, { method: 'PUT', body: input }),
  );

export const useFormAction = (id: string) =>
  useFormMutation((action: 'publish' | 'unpublish') =>
    api<FormDetail>(`/api/forms/${id}/${action}`, { method: 'POST' }),
  );

export const useDeleteForm = () =>
  useFormMutation((id: string) => api<void>(`/api/forms/${id}`, { method: 'DELETE' }));
