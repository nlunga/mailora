import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  BrandKitCreateInput,
  BrandKitList,
  BrandKitSummary,
  BrandKitUpdateInput,
  DesignCreateInput,
  DesignDetail,
  DesignDuplicateInput,
  DesignKind,
  DesignSaved,
  DesignSummary,
  DesignUpdateInput,
  DesignVersionDetail,
  DesignVersionSummary,
  EmailDocument,
  EmailPreview,
  LibraryTemplate,
  SavedSection,
  SavedSectionSummary,
  SectionCreateInput,
  SectionPublishInput,
  SectionUpdateInput,
} from '@mailora/shared';
import { ApiError, api } from '../../lib/api';
import { useSession } from '../auth/session';

function useOrgKey() {
  return useSession().activeOrganisation?.id;
}

export function useDesigns(kind: DesignKind = 'design') {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: ['organisation', orgId, 'designs', 'list', kind],
    queryFn: () =>
      api<{ designs: DesignSummary[] }>(`/api/designs?kind=${kind}`).then((r) => r.designs),
    enabled: Boolean(orgId),
  });
}

/** A design's document for a thumbnail or "use template" (not for editing). */
export function useDesignDocument(id: string | null) {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: ['organisation', orgId, 'designs', 'document', id],
    queryFn: () => api<DesignDetail>(`/api/designs/${id}`),
    enabled: Boolean(orgId && id),
    staleTime: 60_000,
  });
}

/** The built-in templates: the same for everyone and rarely changed. */
export function useTemplateLibrary() {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: ['template-library'],
    queryFn: () =>
      api<{ templates: LibraryTemplate[] }>('/api/templates/library').then((r) => r.templates),
    enabled: Boolean(orgId),
    staleTime: 60 * 60 * 1000,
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
    // Lists only. Creating, copying or deleting never changes another design's
    // document, so loaded thumbnails stay (they are dropped when unmounted), and
    // refetching an open design would remount the builder.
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

/** Copy with options: a design from a template, or a template from a design. */
export const useCopyDesign = () =>
  useDesignMutation(({ id, body }: { id: string; body: DesignDuplicateInput }) =>
    api<{ id: string }>(`/api/designs/${id}/duplicate`, { method: 'POST', body }),
  );

export const useDeleteDesign = () =>
  useDesignMutation((id: string) => api(`/api/designs/${id}`, { method: 'DELETE' }));

export function saveDesign(id: string, input: DesignUpdateInput): Promise<DesignSaved> {
  return api<DesignSaved>(`/api/designs/${id}`, { method: 'PUT', body: input });
}

/**
 * The API renders one email per user at a time, so a request that overlaps
 * another (the live preview and an export or a test, say) waits briefly and
 * tries again instead of failing.
 */
export async function retryWhileRendering<T>(
  request: () => Promise<T>,
  { attempts = 6, waitMs = 500 }: { attempts?: number; waitMs?: number } = {},
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await request();
    } catch (err) {
      const busy =
        err instanceof ApiError && err.status === 429 && err.code === 'RENDER_IN_PROGRESS';
      if (!busy || attempt >= attempts) throw err;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
}

/** Render a design. */
export async function previewEmail(
  document: EmailDocument,
  {
    attempts = 6,
    waitMs = 500,
    designId,
  }: { attempts?: number; waitMs?: number; designId?: string } = {},
): Promise<EmailPreview> {
  return retryWhileRendering(
    () =>
      api<EmailPreview>('/api/email/preview', {
        method: 'POST',
        body: designId ? { document, designId } : { document },
      }),
    { attempts, waitMs },
  );
}

// ---- Version history --------------------------------------------------------

export function useDesignVersions(id: string, enabled: boolean) {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: ['organisation', orgId, 'design-versions', id],
    queryFn: () =>
      api<{ versions: DesignVersionSummary[] }>(`/api/designs/${id}/versions`).then(
        (r) => r.versions,
      ),
    enabled: Boolean(orgId) && enabled,
  });
}

export const fetchDesignVersion = (id: string, versionId: string) =>
  api<DesignVersionDetail>(`/api/designs/${id}/versions/${versionId}`);

export const nameDesignVersion = (id: string, label: string) =>
  api<{ id: string }>(`/api/designs/${id}/versions`, { method: 'POST', body: { label } });

export const restoreDesignVersion = (id: string, versionId: string, revision: number) =>
  api<DesignSaved>(`/api/designs/${id}/versions/${versionId}/restore`, {
    method: 'POST',
    body: { revision },
  });

export const deleteDesignVersion = (id: string, versionId: string) =>
  api(`/api/designs/${id}/versions/${versionId}`, { method: 'DELETE' });

// ---- Saved sections -----------------------------------------------------------

export function useSections() {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: ['organisation', orgId, 'sections'],
    queryFn: () =>
      api<{ sections: SavedSectionSummary[] }>('/api/sections').then((r) => r.sections),
    enabled: Boolean(orgId),
  });
}

/**
 * A section's row, fetched when it is inserted (AUD-126: the list leaves rows
 * out). A version never changes, so it is cached for the session.
 */
export function useSectionLoader() {
  const queryClient = useQueryClient();
  const orgId = useOrgKey();
  const key = (s: Pick<SavedSectionSummary, 'id' | 'version'>) =>
    ['organisation', orgId, 'sections', 'row', s.id, s.version] as const;
  const load = (s: Pick<SavedSectionSummary, 'id' | 'version'>) =>
    queryClient.fetchQuery({
      queryKey: key(s),
      queryFn: () => api<{ section: SavedSection }>(`/api/sections/${s.id}`).then((r) => r.section),
      staleTime: Infinity,
    });
  return {
    load,
    /** Already fetched (so a drag can carry it). */
    cached: (s: Pick<SavedSectionSummary, 'id' | 'version'>) =>
      queryClient.getQueryData<SavedSection>(key(s)),
    prefetch: (s: Pick<SavedSectionSummary, 'id' | 'version'>) => {
      void load(s).catch(() => undefined);
    },
  };
}

function useSectionMutation<TInput, TResult = unknown>(fn: (input: TInput) => Promise<TResult>) {
  const queryClient = useQueryClient();
  const orgId = useOrgKey();
  return useMutation({
    mutationFn: fn,
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ['organisation', orgId, 'sections'] }),
  });
}

export const useCreateSection = () =>
  useSectionMutation((input: SectionCreateInput) =>
    api<{ id: string; version: number }>('/api/sections', { method: 'POST', body: input }),
  );

export const useUpdateSection = () =>
  useSectionMutation(({ id, ...input }: SectionUpdateInput & { id: string }) =>
    api(`/api/sections/${id}`, { method: 'PATCH', body: input }),
  );

export const usePublishSection = () =>
  useSectionMutation(({ id, ...input }: SectionPublishInput & { id: string }) =>
    api<{ version: number }>(`/api/sections/${id}/versions`, { method: 'POST', body: input }),
  );

export const useDeleteSection = () =>
  useSectionMutation((id: string) => api(`/api/sections/${id}`, { method: 'DELETE' }));

// ---- Brand kits ---------------------------------------------------------------

function useBrandKitList<T>(select: (list: BrandKitList) => T) {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: ['organisation', orgId, 'brand-kits'],
    queryFn: () => api<BrandKitList>('/api/brand-kits'),
    select,
    enabled: Boolean(orgId),
  });
}

export const useBrandKits = () => useBrandKitList((list): BrandKitSummary[] => list.brandKits);

/** Kits the app cannot read (stored by another release): they can only be deleted (AUD-131). */
export const useUnreadableBrandKits = () => useBrandKitList((list) => list.unreadable ?? []);

function useBrandMutation<TInput, TResult = unknown>(fn: (input: TInput) => Promise<TResult>) {
  const queryClient = useQueryClient();
  const orgId = useOrgKey();
  return useMutation({
    mutationFn: fn,
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ['organisation', orgId, 'brand-kits'] }),
  });
}

export const useCreateBrandKit = () =>
  useBrandMutation((input: BrandKitCreateInput) =>
    api<{ id: string }>('/api/brand-kits', { method: 'POST', body: input }),
  );

export const useUpdateBrandKit = () =>
  useBrandMutation(({ id, ...input }: BrandKitUpdateInput & { id: string }) =>
    api(`/api/brand-kits/${id}`, { method: 'PATCH', body: input }),
  );

export const useDeleteBrandKit = () =>
  useBrandMutation((id: string) => api(`/api/brand-kits/${id}`, { method: 'DELETE' }));
