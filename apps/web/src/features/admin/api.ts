import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AdminAuditEntry,
  AdminErrorEntry,
  AdminOrganisationDetail,
  AdminOrganisationRow,
  AdminOverview,
  AdminPage,
  AdminPlan,
  AdminSending,
  AdminSessionState,
  AdminSettings,
  AdminUserRow,
  LiveEmailStatus,
  OrganisationStatusResult,
  PlanKey,
  PlatformStatus,
  UpdatePlanInput,
} from '@mailora/shared';
import type { QueryClient } from '@tanstack/react-query';
import { ApiError, api } from '../../lib/api';

/**
 * When the person last used the page. Requests made after a minute without
 * a click or key press (a page refreshing itself) say so, and do not keep
 * the admin session alive: 30 idle minutes end it (ADR-0017).
 */
let lastInteraction = Date.now();
if (typeof window !== 'undefined') {
  const mark = () => {
    lastInteraction = Date.now();
  };
  window.addEventListener('pointerdown', mark, { capture: true, passive: true });
  window.addEventListener('keydown', mark, { capture: true, passive: true });
}

function adminApi<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const idle = Date.now() - lastInteraction > 60_000;
  return api<T>(path, { ...init, headers: idle ? { 'x-mailora-idle': '1' } : undefined });
}

/** The admin session ended: forget its data at once and ask for a code. */
function sessionEnded(queryClient: QueryClient) {
  queryClient.removeQueries({
    queryKey: ['admin'],
    predicate: (q) => q.queryKey[1] !== 'session',
  });
  void queryClient.invalidateQueries({ queryKey: SESSION_KEY });
}

/** The resource snapshot the monitor shows (the API's monitoring module). */
export interface ResourceSnapshot {
  at: string;
  host: {
    hostname: string;
    cpuCount: number;
    loadAverage: [number, number, number];
    memoryTotalBytes: number;
    memoryAvailableBytes: number;
    uptimeSeconds: number;
  };
  process: { kind: string; rssBytes: number; heapUsedBytes: number; uptimeSeconds: number };
  disk: { path: string; totalBytes: number; availableBytes: number } | null;
  database: {
    connections: number;
    activeConnections: number;
    maxConnections: number;
    sizeBytes: number;
    pool: { total: number; idle: number; waiting: number } | null;
  };
  queues: {
    name: string;
    queued: number;
    active: number;
    failed: number;
    oldestReadySeconds: number;
  }[];
  failedJobsLastHour: number;
  workers: {
    id: string;
    host: string;
    pid: number;
    version: string | null;
    startedAt: string;
    lastSeenAt: string;
    stale: boolean;
    rssBytes: number;
    heapUsedBytes: number;
  }[];
  email: {
    provider: string;
    sentLastHour: number;
    sent24h: number;
    hardBounced24h: number;
    complained24h: number;
    status: 'ok' | 'degraded' | 'idle';
  };
  errorsLastHour: number;
  warnings: { key: string; level: 'warning' | 'critical'; message: string }[];
}

const SESSION_KEY = ['admin', 'session'];

/** Customer-facing platform state: maintenance and the announcement. */
export function usePlatformStatus() {
  return useQuery({
    queryKey: ['platform', 'status'],
    queryFn: () => api<PlatformStatus>('/api/platform/status'),
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
  });
}

export function useAdminSession() {
  return useQuery({
    queryKey: SESSION_KEY,
    queryFn: () => api<AdminSessionState>('/api/admin/session'),
    staleTime: 60_000,
  });
}

/**
 * Admin data. When the admin session has ended (idle timeout, revoked), the
 * session query is refreshed and the portal asks for a code again.
 */
function useAdminQuery<T>(
  key: unknown[],
  path: string,
  options: { refetchInterval?: number } = {},
) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: ['admin', ...key],
    queryFn: async () => {
      try {
        return await adminApi<T>(path);
      } catch (err) {
        if (err instanceof ApiError && err.code === 'ADMIN_SESSION_REQUIRED') {
          sessionEnded(queryClient);
        }
        throw err;
      }
    },
    retry: false,
    ...options,
  });
}

function useAdminMutation<V, R = void>(run: (vars: V) => Promise<R>, invalidate: unknown[][] = []) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: () =>
      Promise.all(
        invalidate.map((key) => queryClient.invalidateQueries({ queryKey: ['admin', ...key] })),
      ),
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'ADMIN_SESSION_REQUIRED') {
        sessionEnded(queryClient);
      }
    },
  });
}

export function useEnterAdmin() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (code: string) =>
      api<AdminSessionState>('/api/admin/session', { method: 'POST', body: { code } }),
    onSuccess: (state) => {
      queryClient.setQueryData(SESSION_KEY, state);
      void queryClient.removeQueries({
        queryKey: ['admin'],
        predicate: (q) => q.queryKey[1] !== 'session',
      });
    },
  });
}

export function useLeaveAdmin() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api<void>('/api/admin/session', { method: 'DELETE' }),
    onSettled: () => {
      queryClient.removeQueries({ queryKey: ['admin'] });
    },
  });
}

export const useOverview = () => useAdminQuery<AdminOverview>(['overview'], '/api/admin/overview');

export const useMonitoring = () =>
  useAdminQuery<ResourceSnapshot>(['monitoring'], '/api/admin/monitoring', {
    refetchInterval: 15_000,
  });

export const useSending = () =>
  useAdminQuery<AdminSending>(['sending'], '/api/admin/sending', { refetchInterval: 60_000 });

export const useErrors = () =>
  useAdminQuery<{ data: AdminErrorEntry[] }>(['errors'], '/api/admin/errors', {
    refetchInterval: 60_000,
  });

function listPath(base: string, params: Record<string, string | undefined>) {
  const query = new URLSearchParams(
    Object.entries(params).filter((e): e is [string, string] => Boolean(e[1])),
  ).toString();
  return query ? `${base}?${query}` : base;
}

function useAdminList<T>(key: string, base: string, params: Record<string, string | undefined>) {
  const queryClient = useQueryClient();
  return useInfiniteQuery({
    queryKey: ['admin', key, params],
    queryFn: async ({ pageParam }) => {
      try {
        return await adminApi<AdminPage<T>>(listPath(base, { ...params, cursor: pageParam }));
      } catch (err) {
        if (err instanceof ApiError && err.code === 'ADMIN_SESSION_REQUIRED') {
          sessionEnded(queryClient);
        }
        throw err;
      }
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false,
  });
}

export const useOrganisations = (search: string, status: string) =>
  useAdminList<AdminOrganisationRow>('organisations', '/api/admin/organisations', {
    search: search || undefined,
    status: status || undefined,
  });

export const useOrganisation = (id: string) =>
  useAdminQuery<AdminOrganisationDetail>(['organisation', id], `/api/admin/organisations/${id}`);

export const useSetOrganisationStatus = (id: string) =>
  useAdminMutation(
    (body: { status: 'active' | 'suspended'; reason: string }) =>
      adminApi<OrganisationStatusResult>(`/api/admin/organisations/${id}/status`, {
        method: 'POST',
        body,
      }),
    [['organisation', id], ['organisations'], ['overview']],
  );

export const useAssignPlan = (id: string) =>
  useAdminMutation(
    (body: { planKey: PlanKey; reason: string }) =>
      adminApi<void>(`/api/admin/organisations/${id}/plan`, { method: 'POST', body }),
    [['organisation', id], ['organisations'], ['overview'], ['plans']],
  );

export const useReleaseDomain = (id: string) =>
  useAdminMutation(
    ({ domainId, reason }: { domainId: string; reason: string }) =>
      adminApi<void>(`/api/admin/organisations/${id}/domains/${domainId}/release`, {
        method: 'POST',
        body: { reason },
      }),
    [['organisation', id]],
  );

export const useUsers = (search: string) =>
  useAdminList<AdminUserRow>('users', '/api/admin/users', { search: search || undefined });

export const useLockUser = () =>
  useAdminMutation(
    ({ userId, locked, reason }: { userId: string; locked: boolean; reason: string }) =>
      adminApi<void>(`/api/admin/users/${userId}/lock`, {
        method: 'POST',
        body: { locked, reason },
      }),
    [['users'], ['organisation']],
  );

export const useSignOutUser = () =>
  useAdminMutation(
    ({ userId, reason }: { userId: string; reason: string }) =>
      adminApi<{ sessionsEnded: number }>(`/api/admin/users/${userId}/sign-out`, {
        method: 'POST',
        body: { reason },
      }),
    [['users']],
  );

/** Two-factor sign-in off for a user who lost their phone and codes (slice 22b). */
export const useResetUserMfa = () =>
  useAdminMutation(
    ({ userId, reason }: { userId: string; reason: string }) =>
      adminApi(`/api/admin/users/${userId}/mfa-reset`, { method: 'POST', body: { reason } }),
    [['users']],
  );

export const usePlans = () => useAdminQuery<{ data: AdminPlan[] }>(['plans'], '/api/admin/plans');

export const useUpdatePlan = () =>
  useAdminMutation(
    ({ key, ...body }: UpdatePlanInput & { key: PlanKey }) =>
      adminApi<void>(`/api/admin/plans/${key}`, { method: 'PUT', body }),
    [['plans']],
  );

export const useSettings = () => useAdminQuery<AdminSettings>(['settings'], '/api/admin/settings');

export function useUpdateSetting<K extends keyof AdminSettings>(key: K) {
  const queryClient = useQueryClient();
  return useAdminMutation(
    async ({ value, reason }: { value: AdminSettings[K]; reason: string }) => {
      await adminApi<void>(`/api/admin/settings/${key}`, {
        method: 'PUT',
        body: { value, reason },
      });
      await queryClient.invalidateQueries({ queryKey: ['platform', 'status'] });
    },
    [['settings']],
  );
}

/** Real email from a staging server (ADR-0038). */
export const useLiveEmail = () =>
  useAdminQuery<LiveEmailStatus>(['live-email'], '/api/admin/live-email', {
    refetchInterval: 30_000,
  });

export const useLiveEmailOn = () =>
  useAdminMutation(
    (body: { minutes: number; reason: string; confirm: string; code: string }) =>
      adminApi<LiveEmailStatus>('/api/admin/live-email', { method: 'POST', body }),
    [['live-email']],
  );

export const useLiveEmailOff = () =>
  useAdminMutation(
    () => adminApi<LiveEmailStatus>('/api/admin/live-email', { method: 'DELETE' }),
    [['live-email']],
  );

export function useAudit(organisationId: string | undefined, platformOnly: boolean) {
  const queryClient = useQueryClient();
  return useInfiniteQuery({
    queryKey: ['admin', 'audit', organisationId, platformOnly],
    queryFn: async ({ pageParam }) => {
      try {
        return await adminApi<{ data: AdminAuditEntry[] }>(
          listPath('/api/admin/audit', {
            organisationId,
            platformOnly: platformOnly ? 'true' : undefined,
            before: pageParam === undefined ? undefined : String(pageParam),
          }),
        );
      } catch (err) {
        if (err instanceof ApiError && err.code === 'ADMIN_SESSION_REQUIRED') {
          sessionEnded(queryClient);
        }
        throw err;
      }
    },
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) =>
      last.data.length >= 100 ? last.data[last.data.length - 1]?.id : undefined,
    retry: false,
  });
}
