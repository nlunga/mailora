import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  IMAGE_INPUT_TYPES,
  IMAGE_LIMITS,
  type ImageImport,
  type ImagePage,
  type ImageSummary,
  type ImageUpdate,
  type ImageUsage,
} from '@mailora/shared';
import { ApiError, api, apiUpload } from '../../lib/api';
import { useSession } from '../auth/session';

function useImagesKey() {
  return ['organisation', useSession().activeOrganisation?.id, 'images'] as const;
}

/** The library, newest first, a page at a time; `search` matches names. */
export function useImages(search: string) {
  const key = useImagesKey();
  return useInfiniteQuery({
    queryKey: [...key, 'list', search],
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams();
      if (search) params.set('search', search);
      if (pageParam) params.set('cursor', pageParam);
      const qs = params.toString();
      return api<ImagePage>(`/api/images${qs ? `?${qs}` : ''}`);
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: Boolean(key[1]),
  });
}

export function useImageUsage(id: string | null) {
  const key = useImagesKey();
  return useQuery({
    queryKey: [...key, 'usage', id],
    queryFn: () => api<ImageUsage>(`/api/images/${id}/usage`),
    enabled: Boolean(key[1] && id),
  });
}

type Saved = { image: ImageSummary; duplicate: boolean };

function useImageMutation<TInput, TResult>(fn: (input: TInput) => Promise<TResult>) {
  const queryClient = useQueryClient();
  const key = useImagesKey();
  return useMutation({
    mutationFn: fn,
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  });
}

/** Why a file cannot be uploaded, checked before sending; null when it can. */
export function uploadProblem(file: File): string | null {
  if (!(IMAGE_INPUT_TYPES as readonly string[]).includes(file.type)) {
    return `${file.name}: upload a JPEG, PNG, GIF or WebP image.`;
  }
  if (file.size > IMAGE_LIMITS.maxInputBytes) {
    return `${file.name}: the file is larger than ${IMAGE_LIMITS.maxInputBytes / 1024 / 1024} MB.`;
  }
  return null;
}

/**
 * The server takes a few images at a time and answers 503 BUSY beyond that
 * (AUD-421): wait and try again, a few times.
 */
export async function retryWhenBusy<T>(
  send: () => Promise<T>,
  waitMs = 3000,
  tries = 4,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await send();
    } catch (err) {
      if (!(err instanceof ApiError && err.code === 'BUSY') || attempt >= tries) throw err;
      await new Promise((resolve) => setTimeout(resolve, waitMs * attempt));
    }
  }
}

export const useUploadImage = () =>
  useImageMutation((file: File) => {
    const problem = uploadProblem(file);
    if (problem) return Promise.reject(new ApiError(400, 'INVALID_FILE', problem));
    return retryWhenBusy(() =>
      apiUpload<Saved>(
        `/api/images?name=${encodeURIComponent(file.name.slice(0, 200))}`,
        file,
        file.type,
      ),
    );
  });

export const useImportImage = () =>
  useImageMutation((input: ImageImport) =>
    retryWhenBusy(() => api<Saved>('/api/images/import', { method: 'POST', body: input })),
  );

export const useUpdateImage = () =>
  useImageMutation(({ id, ...input }: ImageUpdate & { id: string }) =>
    api<{ image: ImageSummary }>(`/api/images/${id}`, { method: 'PATCH', body: input }),
  );

export const useDeleteImage = () =>
  useImageMutation((id: string) => api(`/api/images/${id}`, { method: 'DELETE' }));
