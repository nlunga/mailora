import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  BillingOverview,
  BillingProfile,
  BillingProfileInput,
  CheckoutStarted,
  InvoiceDetail,
  InvoiceSummary,
  PlanKey,
} from '@mailora/shared';
import { api } from '../../lib/api';
import { useSession } from '../auth/session';

function useOrgKey() {
  return useSession().activeOrganisation?.id;
}

const key = (orgId: string | undefined, ...rest: unknown[]) => [
  'organisation',
  orgId,
  'billing',
  ...rest,
];

export function useBilling(enabled = true) {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: key(orgId, 'overview'),
    queryFn: () => api<BillingOverview>('/api/billing'),
    enabled: Boolean(orgId) && enabled,
    // Also read by the app-wide banner: not refetched on every page.
    staleTime: 60_000,
  });
}

export function useInvoices() {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: key(orgId, 'invoices'),
    queryFn: () => api<InvoiceSummary[]>('/api/billing/invoices'),
    enabled: Boolean(orgId),
  });
}

export function useInvoice(id: string | undefined) {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: key(orgId, 'invoice', id),
    queryFn: () => api<InvoiceDetail>(`/api/billing/invoices/${id}`),
    enabled: Boolean(orgId && id),
  });
}

function useInvalidate() {
  const orgId = useOrgKey();
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: key(orgId) });
}

export function useCheckout() {
  return useMutation({
    mutationFn: (planKey: PlanKey) =>
      api<CheckoutStarted>('/api/billing/checkout', { method: 'POST', body: { planKey } }),
  });
}

export type CheckoutOutcome =
  { status: 'completed'; planKey: PlanKey } | { status: 'failed' | 'pending' | 'unknown' };

export function useCompleteCheckout() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (reference: string) =>
      api<CheckoutOutcome>(`/api/billing/checkout/${encodeURIComponent(reference)}/complete`, {
        method: 'POST',
      }),
    onSuccess: (outcome) => {
      if (outcome.status === 'completed') void invalidate();
    },
  });
}

export function useChangePlan() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (planKey: PlanKey) =>
      api<void>('/api/billing/change-plan', { method: 'POST', body: { planKey } }),
    onSuccess: invalidate,
  });
}

export function useCancelPlan() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: () => api<void>('/api/billing/cancel', { method: 'POST' }),
    onSuccess: invalidate,
  });
}

export function useResumePlan() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: () => api<void>('/api/billing/resume', { method: 'POST' }),
    onSuccess: invalidate,
  });
}

export function useCardLink() {
  return useMutation({
    mutationFn: () => api<{ url: string }>('/api/billing/card-link', { method: 'POST' }),
  });
}

export function useSaveProfile() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: BillingProfileInput) =>
      api<BillingProfile>('/api/billing/profile', { method: 'PUT', body: input }),
    onSuccess: invalidate,
  });
}

export interface FakePayment {
  reference: string;
  amountMinor: number;
  status: string;
  planCode: string | null;
}

export function useFakePayment(reference: string | null) {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: key(orgId, 'fake', reference),
    queryFn: () => api<FakePayment>(`/api/billing/fake/${encodeURIComponent(reference ?? '')}`),
    enabled: Boolean(orgId && reference),
    retry: false,
  });
}

export function useSettleFakePayment() {
  return useMutation({
    mutationFn: (input: { reference: string; outcome: 'success' | 'failed' }) =>
      api<void>(`/api/billing/fake/${encodeURIComponent(input.reference)}`, {
        method: 'POST',
        body: { outcome: input.outcome },
      }),
  });
}
