import type { AutomationDetail, AutomationEmail, AutomationSummary } from '@mailora/shared';
import { AUDIENCE_ID, TAG_ID } from '../contacts/fixtures.test-helpers';

export const AUTOMATION_ID = '55555555-5555-4555-8555-555555555555';
export const EMAIL_ID = '66666666-6666-4666-8666-666666666666';

export const summary: AutomationSummary = {
  id: AUTOMATION_ID,
  name: 'Welcome series',
  status: 'active',
  audience: { id: AUDIENCE_ID, name: 'Newsletter' },
  trigger: { type: 'subscribed', includeImports: false },
  counts: { entered: 12, inProgress: 4, completed: 7, exited: 0, failed: 1 },
  activatedAt: '2026-12-01T00:00:00Z',
  updatedAt: new Date().toISOString(),
};

export const email: AutomationEmail = {
  campaignId: EMAIL_ID,
  designId: '77777777-7777-4777-8777-777777777777',
  name: 'Welcome series: email 1',
  subject: 'Welcome aboard',
  preheader: '',
  fromName: 'Alice Org',
  fromEmail: 'news@alice.example',
  replyTo: '',
  trackOpens: true,
  trackClicks: true,
  status: 'draft',
  sent: 0,
  opensHumanUnique: 0,
  clicksHumanUnique: 0,
};

/** Draft: send email → wait 2 days → tag. */
export function detail(overrides: Partial<AutomationDetail> = {}): AutomationDetail {
  return {
    ...summary,
    status: 'draft',
    activatedAt: null,
    revision: 3,
    reentry: 'once',
    graph: {
      start: 'nemail',
      nodes: [
        { id: 'nemail', type: 'send_email', config: { campaignId: EMAIL_ID }, next: 'nwait' },
        { id: 'nwait', type: 'wait', config: { amount: 2, unit: 'days' }, next: 'ntag' },
        { id: 'ntag', type: 'add_tag', config: { tagId: TAG_ID }, next: null },
      ],
    },
    unpublishedChanges: false,
    emails: [email],
    issues: [],
    steps: { nwait: { current: 3, done: 5 } },
    createdAt: '2026-12-01T00:00:00Z',
    ...overrides,
  };
}
