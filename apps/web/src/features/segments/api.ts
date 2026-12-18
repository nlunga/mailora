import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  SegmentDefinitionInput,
  SegmentDetail,
  SegmentInput,
  SegmentPreview,
  SegmentSummary,
} from '@mailora/shared';
import { api } from '../../lib/api';
import { useSession } from '../auth/session';

function useOrgKey() {
  return useSession().activeOrganisation?.id;
}

export function useSegments() {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: ['organisation', orgId, 'segments', 'list'],
    queryFn: () => api<{ segments: SegmentSummary[] }>('/api/segments').then((r) => r.segments),
    enabled: Boolean(orgId),
  });
}

export function useSegment(id: string | undefined) {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: ['organisation', orgId, 'segments', 'detail', id],
    queryFn: () => api<SegmentDetail>(`/api/segments/${id}`),
    enabled: Boolean(orgId && id),
  });
}

/**
 * Live count and sample for the builder. `definition` is null while the
 * draft is incomplete; the previous result stays on screen while refetching.
 */
export function useSegmentPreview(definition: SegmentDefinitionInput | null) {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: ['organisation', orgId, 'segments', 'preview', definition],
    queryFn: () =>
      api<SegmentPreview>('/api/segments/preview', { method: 'POST', body: { definition } }),
    enabled: Boolean(orgId && definition),
    placeholderData: keepPreviousData,
    retry: false,
    staleTime: 30_000,
  });
}

function useSegmentMutation<TInput, TResult = unknown>(fn: (input: TInput) => Promise<TResult>) {
  const queryClient = useQueryClient();
  const orgId = useOrgKey();
  return useMutation({
    mutationFn: fn,
    onSuccess: () =>
      queryClient.invalidateQueries({
        predicate: (q) =>
          q.queryKey[0] === 'organisation' &&
          q.queryKey[1] === orgId &&
          q.queryKey[2] === 'segments',
      }),
  });
}

export const useCreateSegment = () =>
  useSegmentMutation((input: SegmentInput) =>
    api<{ id: string }>('/api/segments', { method: 'POST', body: input }),
  );

export const useUpdateSegment = (id: string) =>
  useSegmentMutation((input: SegmentInput) =>
    api(`/api/segments/${id}`, { method: 'PUT', body: input }),
  );

export const useDeleteSegment = () =>
  useSegmentMutation((id: string) => api(`/api/segments/${id}`, { method: 'DELETE' }));

export const useCountSegment = () =>
  useSegmentMutation((id: string) =>
    api<{ count: number; countedAt: string }>(`/api/segments/${id}/count`, { method: 'POST' }),
  );
