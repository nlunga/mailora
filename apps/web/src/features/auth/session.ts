import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LoginInput, MeResponse, Permission, RegisterInput } from '@mailora/shared';
import { ApiError, api } from '../../lib/api';

export const meQueryKey = ['me'] as const;

/** The signed-in user, or `null` when signed out. Other errors propagate. */
export function useMe() {
  return useQuery({
    queryKey: meQueryKey,
    queryFn: async (): Promise<MeResponse | null> => {
      try {
        return await api<MeResponse>('/api/auth/me');
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return null;
        throw err;
      }
    },
    staleTime: 60_000,
  });
}

/** Signed-in data for components rendered inside the authenticated shell. */
export function useSession(): MeResponse {
  const { data } = useMe();
  if (!data) throw new Error('useSession used outside an authenticated route');
  return data;
}

export function useCan(permission: Permission): boolean {
  const { data } = useMe();
  return data?.activeOrganisation?.permissions.includes(permission) ?? false;
}

function useSetSession() {
  const queryClient = useQueryClient();
  return (me: MeResponse | null) => {
    // Organisation-scoped caches must never survive a change of user or tenant.
    queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== meQueryKey[0] });
    queryClient.setQueryData(meQueryKey, me);
  };
}

export function useLogin() {
  const setSession = useSetSession();
  return useMutation({
    mutationFn: (input: LoginInput) =>
      api<MeResponse>('/api/auth/login', { method: 'POST', body: input }),
    onSuccess: setSession,
  });
}

export function useRegister() {
  const setSession = useSetSession();
  return useMutation({
    mutationFn: (input: RegisterInput) =>
      api<MeResponse>('/api/auth/register', { method: 'POST', body: input }),
    onSuccess: setSession,
  });
}

/**
 * Sign out, then hard-navigate to the sign-in page. The full page load discards
 * every in-memory cache (no tenant data survives sign-out) and avoids the auth
 * guard racing the navigation.
 */
export function useLogout() {
  return useMutation({
    mutationFn: () => api<void>('/api/auth/logout', { method: 'POST' }),
    onSettled: () => window.location.replace('/login'),
  });
}

export function useSwitchOrganisation() {
  const setSession = useSetSession();
  return useMutation({
    mutationFn: (organisationId: string) =>
      api<MeResponse>('/api/organisations/switch', { method: 'POST', body: { organisationId } }),
    onSuccess: setSession,
  });
}

export function useCreateOrganisation() {
  const setSession = useSetSession();
  return useMutation({
    mutationFn: (name: string) =>
      api<MeResponse>('/api/organisations', { method: 'POST', body: { name } }),
    onSuccess: setSession,
  });
}
