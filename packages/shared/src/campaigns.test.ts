import { describe, expect, it } from 'vitest';
import {
  campaignScheduleSchema,
  campaignTestSchema,
  campaignUpdateSchema,
  isCampaignArchivable,
  isCampaignDeletable,
  isCampaignEditable,
  CAMPAIGN_STATUSES,
  isFreeMailDomain,
} from './campaigns.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

describe('campaign schemas', () => {
  it('accepts partial settings, allows empty addresses in drafts, and refuses bad input', () => {
    expect(campaignUpdateSchema.parse({ fromEmail: '', replyTo: ' News@Acme.Example ' })).toEqual({
      fromEmail: '',
      replyTo: 'news@acme.example',
    });
    expect(campaignUpdateSchema.parse({ excludeAudienceIds: [A, A, B] })).toEqual({
      excludeAudienceIds: [A, B],
    });
    for (const bad of [
      {},
      { subject: 'two\nlines' },
      { fromEmail: 'nope' },
      {
        excludeSegmentIds: [
          A,
          B,
          A.replace('1', '3'),
          A.replace('1', '4'),
          A.replace('1', '5'),
          A.replace('1', '6'),
        ],
      },
      { name: '' },
    ]) {
      expect(campaignUpdateSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('schedules now or at an ISO time, with a confirmed count', () => {
    expect(campaignScheduleSchema.safeParse({ sendAt: 'now', confirmRecipients: 3 }).success).toBe(
      true,
    );
    expect(
      campaignScheduleSchema.safeParse({
        sendAt: '2027-01-01T09:00:00+02:00',
        confirmRecipients: 3,
      }).success,
    ).toBe(true);
    expect(
      campaignScheduleSchema.safeParse({ sendAt: 'tomorrow', confirmRecipients: 3 }).success,
    ).toBe(false);
    expect(campaignScheduleSchema.safeParse({ sendAt: 'now', confirmRecipients: 0 }).success).toBe(
      false,
    );
  });

  it('limits test recipients', () => {
    expect(campaignTestSchema.parse({ userIds: [A, A] })).toEqual({ userIds: [A] });
    expect(campaignTestSchema.safeParse({ userIds: [] }).success).toBe(false);
  });

  it('allows editing only drafts, and never deleting or archiving campaigns in delivery', () => {
    expect(CAMPAIGN_STATUSES.filter(isCampaignEditable)).toEqual(['draft']);
    expect(CAMPAIGN_STATUSES.filter(isCampaignDeletable)).toEqual(['draft', 'cancelled', 'failed']);
    expect(CAMPAIGN_STATUSES.filter(isCampaignArchivable)).toEqual([
      'draft',
      'completed',
      'cancelled',
      'failed',
    ]);
  });

  it('recognises free-mail domains and their subdomains only', () => {
    expect(isFreeMailDomain('gmail.com')).toBe(true);
    expect(isFreeMailDomain('Mail.GMAIL.com')).toBe(true);
    expect(isFreeMailDomain('notgmail.com')).toBe(false);
    expect(isFreeMailDomain('gmail.com.example')).toBe(false);
    expect(isFreeMailDomain('acme.example')).toBe(false);
  });
});
