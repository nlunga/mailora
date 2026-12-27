import type {
  AnalyticsOverview,
  AnalyticsPeriod,
  CampaignPerformanceRow,
  CampaignReport,
  EngagementRates,
} from '@mailora/shared';
import { addDays } from '@mailora/shared';
import { presetRange } from './range';

export const CAMPAIGN_A = '11111111-1111-4111-8111-111111111111';
export const CAMPAIGN_B = '22222222-2222-4222-8222-222222222222';
export const CAMPAIGN_C = '33333333-3333-4333-8333-333333333333';

const rates = (over: Partial<EngagementRates> = {}): EngagementRates => ({
  openRate: 0.42,
  clickRate: 0.051,
  clickToOpenRate: 0.12,
  bounceRate: 0.01,
  complaintRate: 0,
  unsubscribeRate: 0.002,
  ...over,
});

export const row = (over: Partial<CampaignPerformanceRow> = {}): CampaignPerformanceRow => ({
  id: CAMPAIGN_A,
  name: 'December news',
  status: 'completed',
  startedAt: '2026-12-10T09:00:00.000Z',
  audienceName: 'Newsletter',
  totals: {
    sent: 1200,
    delivered: null,
    hardBounces: 8,
    softBounces: 4,
    complaints: 0,
    unsubscribes: 2,
    opensUnique: 700,
    opensHumanUnique: 500,
    clicksUnique: 70,
    clicksHumanUnique: 60,
  },
  rates: rates(),
  ...over,
});

const period = (
  from: string,
  to: string,
  over: Partial<AnalyticsPeriod> = {},
): AnalyticsPeriod => ({
  from,
  to,
  sent: 1200,
  delivered: 0,
  hardBounces: 8,
  softBounces: 4,
  complaints: 0,
  unsubscribes: 2,
  humanOpens: 500,
  humanClicks: 60,
  campaignsSent: 1,
  newContacts: 40,
  newSubscriptions: 35,
  unsubscribedContacts: 3,
  rates: rates(),
  ...over,
});

export function overview(over: Partial<AnalyticsOverview> = {}): AnalyticsOverview {
  const r = presetRange(30);
  const prevTo = addDays(r.from, -1);
  return {
    current: period(r.from, r.to),
    previous: period(addDays(prevTo, -29), prevTo, {
      sent: 1000,
      rates: rates({ openRate: 0.4, bounceRate: 0.02 }),
    }),
    contacts: { total: 1500, activeSubscribers: 1320 },
    days: Array.from({ length: 30 }, (_, i) => ({
      day: addDays(r.from, i),
      sent: i === 20 ? 1200 : 0,
      humanOpens: i >= 20 ? 50 : 0,
      humanClicks: i >= 20 ? 6 : 0,
      bounces: 0,
      complaints: 0,
      unsubscribes: 0,
      newSubscriptions: 1,
      unsubscribedContacts: 0,
    })),
    campaigns: [row()],
    activity: [
      {
        action: 'campaign.completed',
        label: 'Campaign finished sending',
        targetType: 'campaign',
        targetId: CAMPAIGN_A,
        name: 'December news',
        at: new Date().toISOString(),
      },
    ],
    automations: {
      current: { entered: 0, completed: 0, exited: 0, failed: 0 },
      previous: { entered: 0, completed: 0, exited: 0, failed: 0 },
      inProgress: 0,
      top: [],
    },
    revenue: {
      current: { orders: 0, revenue: {}, attributedOrders: 0, attributedRevenue: {} },
      previous: { orders: 0, revenue: {}, attributedOrders: 0, attributedRevenue: {} },
    },
    refreshedAt: new Date().toISOString(),
    ...over,
  };
}

export const report = (over: Partial<CampaignReport> = {}): CampaignReport => ({
  campaignId: CAMPAIGN_A,
  name: 'December news',
  status: 'completed',
  startedAt: '2026-12-10T09:00:00.000Z',
  completedAt: '2026-12-10T09:05:00.000Z',
  trackOpens: true,
  trackClicks: true,
  refreshedAt: new Date().toISOString(),
  recipients: 1210,
  failed: 0,
  skipped: 10,
  totals: { ...row().totals, opensTotal: 900, clicksTotal: 85 },
  rates: rates(),
  links: [
    {
      idx: 0,
      url: 'https://example.com/read',
      clicks: 80,
      uniqueClicks: 65,
      humanUniqueClicks: 58,
    },
    { idx: 1, url: 'https://example.com/shop', clicks: 5, uniqueClicks: 5, humanUniqueClicks: 2 },
  ],
  devices: { mobile: 300, desktop: 200 },
  countries: {},
  clients: { apple_mail: 400, gmail: 150 },
  timeline: [
    { hour: '2026-12-10T09:00:00.000Z', opens: 200, clicks: 30 },
    { hour: '2026-12-10T10:00:00.000Z', opens: 120, clicks: 12 },
  ],
  orders: 0,
  revenue: {},
  ...over,
});
