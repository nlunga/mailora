import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  DesignCreateInput,
  DesignDetail,
  DesignSaved,
  DesignSummary,
  DesignUpdateInput,
  EmailDocument,
  EmailPreview,
} from '@mailora/shared';
import { ApiError, api } from '../../lib/api';
import { useSession } from '../auth/session';

function useOrgKey() {
  return useSession().activeOrganisation?.id;
}

export function useDesigns() {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: ['organisation', orgId, 'designs', 'list'],
    queryFn: () => api<{ designs: DesignSummary[] }>('/api/designs').then((r) => r.designs),
    enabled: Boolean(orgId),
  });
}

export function useDesign(id: string | undefined) {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: ['organisation', orgId, 'designs', 'detail', id],
    queryFn: () => api<DesignDetail>(`/api/designs/${id}`),
    enabled: Boolean(orgId && id),
    // The builder owns the document once loaded: never refetch it underneath an editor.
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    gcTime: 0,
  });
}

function useDesignMutation<TInput, TResult = unknown>(fn: (input: TInput) => Promise<TResult>) {
  const queryClient = useQueryClient();
  const orgId = useOrgKey();
  return useMutation({
    mutationFn: fn,
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ['organisation', orgId, 'designs', 'list'] }),
  });
}

export const useCreateDesign = () =>
  useDesignMutation((input: DesignCreateInput) =>
    api<{ id: string }>('/api/designs', { method: 'POST', body: input }),
  );

export const useDuplicateDesign = () =>
  useDesignMutation((id: string) =>
    api<{ id: string }>(`/api/designs/${id}/duplicate`, { method: 'POST', body: {} }),
  );

export const useDeleteDesign = () =>
  useDesignMutation((id: string) => api(`/api/designs/${id}`, { method: 'DELETE' }));

export function saveDesign(id: string, input: DesignUpdateInput): Promise<DesignSaved> {
  return api<DesignSaved>(`/api/designs/${id}`, { method: 'PUT', body: input });
}

/**
 * Render a design. The API renders one preview per user at a time, so a
 * request that overlaps another (the live preview and an export, say) waits
 * briefly and tries again instead of failing.
 */
export async function previewEmail(
  document: EmailDocument,
  { attempts = 6, waitMs = 500 } = {},
): Promise<EmailPreview> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await api<EmailPreview>('/api/email/preview', { method: 'POST', body: { document } });
    } catch (err) {
      const busy =
        err instanceof ApiError && err.status === 429 && err.code === 'RENDER_IN_PROGRESS';
      if (!busy || attempt >= attempts) throw err;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
}
