import { useInfiniteQuery } from '@tanstack/react-query';
import type { AuditCategory, AuditPage } from '@mailora/shared';
import { api } from '../../lib/api';

export interface AuditFilters {
  category?: AuditCategory;
  actorUserId?: string;
  from?: string;
  to?: string;
}

/** The organisation's audit log, newest first, 50 entries a page (slice A). */
export function useAuditLog(orgId: string | undefined, filters: AuditFilters) {
  return useInfiniteQuery({
    queryKey: ['organisation', orgId, 'audit', filters],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(filters)) {
        if (value) params.set(key, value);
      }
      if (pageParam) params.set('cursor', pageParam);
      const query = params.toString();
      return api<AuditPage>(`/api/organisation/audit${query ? `?${query}` : ''}`);
    },
    getNextPageParam: (last) => last.nextCursor,
    enabled: Boolean(orgId),
  });
}
