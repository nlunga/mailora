import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CreateExportInput, ExportSummary } from '@mailora/shared';
import { api } from '../../lib/api';
import { useSession } from '../auth/session';

const key = (orgId: string | undefined) => ['organisation', orgId, 'exports'] as const;

/** Your exports in this organisation; refreshed every few seconds while one is being built. */
export function useExports() {
  const orgId = useSession().activeOrganisation?.id;
  return useQuery({
    queryKey: key(orgId),
    queryFn: () => api<{ items: ExportSummary[] }>('/api/exports'),
    enabled: Boolean(orgId),
    refetchInterval: (q) =>
      q.state.data?.items.some((e) => e.status === 'queued' || e.status === 'running')
        ? 5_000
        : false,
  });
}

export function useAskForExport() {
  const orgId = useSession().activeOrganisation?.id;
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateExportInput) =>
      api<ExportSummary>('/api/exports', { method: 'POST', body: input }),
    onSuccess: () => client.invalidateQueries({ queryKey: key(orgId) }),
  });
}

export function useRemoveExport() {
  const orgId = useSession().activeOrganisation?.id;
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/api/exports/${id}`, { method: 'DELETE' }),
    onSuccess: () => client.invalidateQueries({ queryKey: key(orgId) }),
  });
}

export const downloadUrl = (id: string) => `/api/exports/${id}/download`;
