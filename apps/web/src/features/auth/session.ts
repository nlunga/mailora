import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  LoginInput,
  MeResponse,
  MfaRequiredResponse,
  PasswordResetConfirmInput,
  PasswordResetRequestInput,
  Permission,
  RegisterInput,
} from '@mailora/shared';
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

export function useSetSession() {
  const queryClient = useQueryClient();
  return async (me: MeResponse | null) => {
    // A `me` request still in flight (e.g. the page's first load) would
    // otherwise resolve after this and overwrite the new session with old data.
    await queryClient.cancelQueries({ queryKey: meQueryKey });
    // Organisation-scoped caches must never survive a change of user or tenant.
    queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== meQueryKey[0] });
    queryClient.setQueryData(meQueryKey, me);
  };
}

/**
 * Re-read the session after a server-side change. Cancels any in-flight `me`
 * request first: TanStack Query joins a pending first fetch rather than
 * restarting it, and that response may predate the change.
 */
async function refreshSession(queryClient: ReturnType<typeof useQueryClient>) {
  await queryClient.cancelQueries({ queryKey: meQueryKey });
  await queryClient.invalidateQueries({ queryKey: meQueryKey });
}

/**
 * Sign in. With two-factor sign-in on, the answer is `mfa_required` and no
 * session yet: finish with `useMfaSignIn` (slice 22b).
 */
export function useLogin() {
  const setSession = useSetSession();
  return useMutation({
    mutationFn: (input: LoginInput) =>
      api<MeResponse | MfaRequiredResponse>('/api/auth/login', { method: 'POST', body: input }),
    onSuccess: async (result) => {
      if ('user' in result) await setSession(result);
    },
  });
}

export function useMfaSignIn() {
  const setSession = useSetSession();
  return useMutation({
    mutationFn: (input: { code: string }) =>
      api<MeResponse>('/api/auth/mfa', { method: 'POST', body: input }),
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
export function useLogout(redirectTo = '/login') {
  return useMutation({
    mutationFn: () => api<void>('/api/auth/logout', { method: 'POST' }),
    onSettled: () => window.location.replace(redirectTo),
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

// ---- Account recovery and verification -------------------------------------

export function useVerifyEmail() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (token: string) =>
      api<{ status: 'verified' }>('/api/auth/verify-email', { method: 'POST', body: { token } }),
    onSuccess: () => refreshSession(queryClient),
  });
}

export function useResendVerification() {
  return useMutation({
    mutationFn: () =>
      api<{ status: 'sent' | 'already_verified' }>('/api/auth/verify-email/resend', {
        method: 'POST',
      }),
  });
}

export function useRequestPasswordReset() {
  return useMutation({
    mutationFn: (input: PasswordResetRequestInput) =>
      api<{ status: 'sent' }>('/api/auth/password-reset/request', { method: 'POST', body: input }),
  });
}

export function useConfirmPasswordReset() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: PasswordResetConfirmInput) =>
      api<{ status: 'password_changed' }>('/api/auth/password-reset/confirm', {
        method: 'POST',
        body: input,
      }),
    // Every session was revoked server-side, including this browser's.
    onSuccess: async () => {
      await queryClient.cancelQueries();
      queryClient.clear();
      queryClient.setQueryData(meQueryKey, null);
    },
  });
}
