import { useQuery } from '@tanstack/react-query';
import type {
  AnalyticsOverview,
  AudienceReportRow,
  CampaignPerformanceRow,
  CampaignReport,
} from '@mailora/shared';
import { api } from '../../lib/api';
import { useSession } from '../auth/session';
import type { DateRange } from './range';

function useOrgKey() {
  return useSession().activeOrganisation?.id;
}

const qs = (r: DateRange) => `from=${r.from}&to=${r.to}`;
/** Figures refresh every few minutes on the server; a minute's staleness is fine. */
const staleTime = 60_000;

export function useAnalyticsOverview(range: DateRange, enabled = true) {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: ['organisation', orgId, 'analytics', 'overview', range.from, range.to],
    queryFn: () => api<AnalyticsOverview>(`/api/analytics/overview?${qs(range)}`),
    enabled: Boolean(orgId) && enabled,
    staleTime,
    placeholderData: (previous) => previous,
  });
}

export function useCampaignPerformance(range: DateRange) {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: ['organisation', orgId, 'analytics', 'campaigns', range.from, range.to],
    queryFn: () =>
      api<{ campaigns: CampaignPerformanceRow[] }>(`/api/analytics/campaigns?${qs(range)}`).then(
        (r) => r.campaigns,
      ),
    enabled: Boolean(orgId),
    staleTime,
    placeholderData: (previous) => previous,
  });
}

export function useAudienceReport(range: DateRange) {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: ['organisation', orgId, 'analytics', 'audiences', range.from, range.to],
    queryFn: () =>
      api<{ audiences: AudienceReportRow[] }>(`/api/analytics/audiences?${qs(range)}`).then(
        (r) => r.audiences,
      ),
    enabled: Boolean(orgId),
    staleTime,
    placeholderData: (previous) => previous,
  });
}

export function useCampaignReport(id: string, enabled: boolean, live: boolean) {
  const orgId = useOrgKey();
  return useQuery({
    queryKey: ['organisation', orgId, 'analytics', 'report', id],
    queryFn: () => api<CampaignReport>(`/api/campaigns/${id}/report`),
    enabled: Boolean(orgId) && enabled,
    staleTime,
    // While sending, pick up each rollup (every five minutes) without a reload.
    refetchInterval: live ? 60_000 : false,
  });
}

export const exportUrls = {
  campaigns: (r: DateRange) => `/api/analytics/campaigns.csv?${qs(r)}`,
  report: (id: string) => `/api/campaigns/${id}/report.csv`,
  activity: (id: string) => `/api/campaigns/${id}/activity.csv`,
};
