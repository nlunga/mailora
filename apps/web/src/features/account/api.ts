import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  OrganisationSecurityInput,
  ChangeEmailInput,
  ChangePasswordInput,
  MeResponse,
  MfaSetupResponse,
  MfaStatusResponse,
  RecoveryCodesResponse,
  RenameOrganisationInput,
  UpdateProfileInput,
} from '@mailora/shared';
import { api } from '../../lib/api';
import { meQueryKey } from '../auth/session';

/** Account settings and organisation rename (slice 22a). */

function useSessionUpdate() {
  const queryClient = useQueryClient();
  return {
    /** The API answered with the updated session. */
    set: async (me: MeResponse) => {
      await queryClient.cancelQueries({ queryKey: meQueryKey });
      queryClient.setQueryData(meQueryKey, me);
    },
    /** Re-read the session after a change the answer does not include. */
    refresh: async () => {
      await queryClient.cancelQueries({ queryKey: meQueryKey });
      await queryClient.invalidateQueries({ queryKey: meQueryKey });
    },
  };
}

export function useUpdateProfile() {
  const session = useSessionUpdate();
  return useMutation({
    mutationFn: (input: UpdateProfileInput) =>
      api<MeResponse>('/api/account/profile', { method: 'PATCH', body: input }),
    onSuccess: session.set,
  });
}

export function useChangePassword() {
  return useMutation({
    mutationFn: (input: ChangePasswordInput) =>
      api<{ status: 'password_changed' }>('/api/account/password', { method: 'POST', body: input }),
  });
}

export function useRequestEmailChange() {
  const session = useSessionUpdate();
  return useMutation({
    mutationFn: (input: ChangeEmailInput) =>
      api<{ status: 'sent' }>('/api/account/email', { method: 'POST', body: input }),
    onSuccess: session.refresh,
  });
}

export function useCancelEmailChange() {
  const session = useSessionUpdate();
  return useMutation({
    mutationFn: () => api('/api/account/email', { method: 'DELETE' }),
    onSuccess: session.refresh,
  });
}

export function useConfirmEmailChange() {
  const session = useSessionUpdate();
  return useMutation({
    mutationFn: (token: string) =>
      api<{ status: 'email_changed'; email: string }>('/api/auth/email-change/confirm', {
        method: 'POST',
        body: { token },
      }),
    onSuccess: session.refresh,
  });
}

/** The undo link sent to the previous address (AUD-387). */
export function useUndoEmailChange() {
  const session = useSessionUpdate();
  return useMutation({
    mutationFn: (token: string) =>
      api<{ status: 'email_restored'; email: string; mfaTurnedOff: boolean }>(
        '/api/auth/email-change/undo',
        {
          method: 'POST',
          body: { token },
        },
      ),
    // Every session ended, this browser's included.
    onSuccess: session.refresh,
  });
}

export function useRenameOrganisation() {
  const session = useSessionUpdate();
  return useMutation({
    mutationFn: (input: RenameOrganisationInput) =>
      api<MeResponse>('/api/organisation', { method: 'PATCH', body: input }),
    onSuccess: session.set,
  });
}

/** Whether every member must use two-factor sign-in (AUD-400). */
export function useOrganisationSecurity() {
  const session = useSessionUpdate();
  return useMutation({
    mutationFn: (input: OrganisationSecurityInput) =>
      api<MeResponse>('/api/organisation/security', { method: 'PUT', body: input }),
    onSuccess: session.set,
  });
}

/** Two-factor sign-in (slice 22b). */
export const mfaStatusKey = ['account', 'mfa'] as const;

export function useMfaStatus() {
  return useQuery({
    queryKey: mfaStatusKey,
    queryFn: () => api<MfaStatusResponse>('/api/account/mfa'),
  });
}

function useMfaChanged() {
  const queryClient = useQueryClient();
  const session = useSessionUpdate();
  return async () => {
    await queryClient.invalidateQueries({ queryKey: mfaStatusKey });
    await session.refresh();
  };
}

export function useStartMfaSetup() {
  return useMutation({
    mutationFn: (input: { currentPassword: string }) =>
      api<MfaSetupResponse>('/api/account/mfa/setup', { method: 'POST', body: input }),
  });
}

export function useEnableMfa() {
  const changed = useMfaChanged();
  return useMutation({
    mutationFn: (input: { code: string }) =>
      api<RecoveryCodesResponse>('/api/account/mfa/enable', { method: 'POST', body: input }),
    onSuccess: changed,
  });
}

export function useDisableMfa() {
  const changed = useMfaChanged();
  return useMutation({
    mutationFn: (input: { currentPassword: string; code: string }) =>
      api('/api/account/mfa/disable', { method: 'POST', body: input }),
    onSuccess: changed,
  });
}

export function useNewRecoveryCodes() {
  const changed = useMfaChanged();
  return useMutation({
    mutationFn: (input: { code: string }) =>
      api<RecoveryCodesResponse>('/api/account/mfa/recovery-codes', {
        method: 'POST',
        body: input,
      }),
    onSuccess: changed,
  });
}
