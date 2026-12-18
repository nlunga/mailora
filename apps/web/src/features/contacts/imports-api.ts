import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ImportDetail,
  ImportLimits,
  ImportStartInput,
  ImportSummary,
  Page,
} from '@mailora/shared';
import { api, apiUpload } from '../../lib/api';
import { useSession } from '../auth/session';

function useOrgId() {
  return useSession().activeOrganisation?.id;
}

const ACTIVE = new Set(['uploading', 'queued', 'processing']);

export function useImports() {
  const orgId = useOrgId();
  return useInfiniteQuery({
    queryKey: ['organisation', orgId, 'imports', 'list'],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      api<Page<ImportSummary>>(`/api/imports${pageParam ? `?cursor=${pageParam}` : ''}`),
    getNextPageParam: (last) => last.nextCursor,
    enabled: Boolean(orgId),
    // Keep progress moving while anything on the page is still running.
    refetchInterval: (q) =>
      q.state.data?.pages.some((p) => p.items.some((i) => ACTIVE.has(i.status))) ? 3000 : false,
  });
}

export function useImportLimits() {
  const orgId = useOrgId();
  return useQuery({
    queryKey: ['organisation', orgId, 'imports', 'limits'],
    queryFn: () => api<ImportLimits>('/api/imports/limits'),
    enabled: Boolean(orgId),
    staleTime: Infinity,
  });
}

export function useImport(id: string) {
  const orgId = useOrgId();
  const queryClient = useQueryClient();
  const key = ['organisation', orgId, 'imports', 'detail', id];
  return useQuery({
    queryKey: key,
    queryFn: async () => {
      const previous = queryClient.getQueryData<ImportDetail>(key);
      const detail = await api<ImportDetail>(`/api/imports/${id}`);
      // Contacts, audience counts and tag counts change when an import runs:
      // refresh them when its status changes, not on every progress poll.
      if (previous && previous.status !== detail.status) {
        void queryClient.invalidateQueries({
          predicate: (q) =>
            q.queryKey[0] === 'organisation' &&
            q.queryKey[1] === orgId &&
            ['contacts', 'audiences', 'tags'].includes(String(q.queryKey[2])),
        });
      }
      return detail;
    },
    enabled: Boolean(orgId),
    refetchInterval: (q) => (q.state.data && ACTIVE.has(q.state.data.status) ? 1500 : false),
  });
}

function useImportMutation<TInput, TResult>(fn: (input: TInput) => Promise<TResult>) {
  const queryClient = useQueryClient();
  const orgId = useOrgId();
  return useMutation({
    mutationFn: fn,
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ['organisation', orgId, 'imports'] }),
  });
}

export const useUploadImport = () =>
  useImportMutation((file: File) =>
    apiUpload<ImportDetail>(
      `/api/imports?fileName=${encodeURIComponent(file.name)}`,
      file,
      'text/csv',
    ),
  );

export const useStartImport = (id: string) =>
  useImportMutation((input: ImportStartInput) =>
    api<{ status: string }>(`/api/imports/${id}/start`, { method: 'POST', body: input }),
  );

export const useCancelImport = (id: string) =>
  useImportMutation(() => api<{ status: string }>(`/api/imports/${id}/cancel`, { method: 'POST' }));
