import type { ApiErrorBody } from '@mailora/shared';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fieldErrors: Record<string, string[]> = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * JSON fetch against the Mailora API. Same-origin only: the session cookie is
 * sent automatically and the browser adds the Origin header the API checks.
 */
export function api<T>(
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<T> {
  return send<T>(path, {
    method: init.method ?? 'GET',
    headers: {
      ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...init.headers,
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

/**
 * POST a file as the raw request body (no multipart). The browser streams the
 * file from disk, so a large upload is never copied into memory here.
 */
export function apiUpload<T>(path: string, file: Blob, contentType: string): Promise<T> {
  return send<T>(path, { method: 'POST', headers: { 'Content-Type': contentType }, body: file });
}

async function send<T>(path: string, init: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { ...init, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach Mailora. Check your connection.');
  }

  if (response.status === 204) return undefined as T;

  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const body = data as Partial<ApiErrorBody> | null;
    throw new ApiError(
      response.status,
      body?.error?.code ?? 'UNKNOWN_ERROR',
      body?.error?.message ?? 'Something went wrong. Please try again.',
      body?.error?.fieldErrors ?? {},
    );
  }
  return data as T;
}
