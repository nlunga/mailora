import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  starterDocument,
  type CampaignCheck,
  type CampaignDelivery,
  type CampaignDetail,
  type CampaignRecipientEntry,
  type OrganisationRole,
} from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../test-utils';
import { AUDIENCE_ID, audiencesBody, meAs, segmentsBody } from '../contacts/fixtures.test-helpers';
import { report } from '../analytics/fixtures.test-helpers';
import CampaignPage from './CampaignPage';

afterEach(() => vi.unstubAllGlobals());

const ID = '77777777-7777-4777-8777-777777777777';
const DESIGN = '66666666-6666-4666-8666-666666666666';

const detail = (over: Partial<CampaignDetail> = {}): CampaignDetail => ({
  id: ID,
  name: 'March news',
  kind: 'regular',
  status: 'draft',
  subject: 'Hello',
  audience: { id: AUDIENCE_ID, name: 'Newsletter' },
  recipientCount: null,
  scheduledAt: null,
  queuedAt: null,
  completedAt: null,
  archivedAt: null,
  updatedAt: '2026-12-18T10:00:00Z',
  updatedBy: null,
  designId: DESIGN,
  fromName: 'Acme',
  fromEmail: 'news@acme.example',
  replyTo: '',
  preheader: '',
  segment: null,
  abTest: null,
  dataFields: [],
  pauseCause: null,
  rss: null,
  rssParent: null,
  excludeAudienceIds: [],
  excludeSegmentIds: [],
  trackOpens: true,
  trackClicks: true,
  failureReason: null,
  cancelledAt: null,
  createdAt: '2026-12-18T09:00:00Z',
  delivery: null,
  ...over,
});

const ready: CampaignCheck = {
  ready: true,
  issues: [
    {
      severity: 'warning',
      field: 'fromEmail',
      code: 'SENDER_DOMAIN_UNVERIFIED',
      message: 'acme.example is not verified yet.',
    },
  ],
  recipients: 2,
  leftOut: 1,
};

type Handlers = Parameters<typeof routeFetch>[0];

function open(
  role: OrganisationRole,
  campaign: CampaignDetail,
  check: CampaignCheck = ready,
  extra: Handlers = {},
) {
  const sent: Array<{ key: string; body: unknown }> = [];
  const record =
    (key: string, status: number, body: unknown = {}) =>
    (sentBody: unknown) => {
      sent.push({ key, body: sentBody });
      return { status, body };
    };
  routeFetch({
    [`GET /api/campaigns/${ID}`]: () => ({ status: 200, body: campaign }),
    [`GET /api/campaigns/${ID}/check`]: () => ({ status: 200, body: check }),
    [`GET /api/campaigns/${ID}/report`]: () => ({
      status: 200,
      body: report({ campaignId: ID }),
    }),
    [`PATCH /api/campaigns/${ID}`]: record('patch', 204),
    [`POST /api/campaigns/${ID}/schedule`]: record('schedule', 200, {
      status: 'scheduled',
      scheduledAt: new Date().toISOString(),
    }),
    [`POST /api/campaigns/${ID}/test`]: record('test', 202, { sent: 1, remaining: 29 }),
    'GET /api/audiences': () => ({ status: 200, body: audiencesBody }),
    'GET /api/segments': () => ({ status: 200, body: segmentsBody }),
    'GET /api/organisation/members': () => ({
      status: 200,
      body: {
        members: [
          { userId: 'u1', name: 'Me', email: 'me@example.com', role, joinedAt: '2026-01-01' },
        ],
        nextCursor: null,
      },
    }),
    [`GET /api/designs/${DESIGN}`]: () => ({
      status: 200,
      body: { id: DESIGN, kind: 'campaign', document: starterDocument(), campaign: null },
    }),
    ...extra,
  });
  renderRoutes([{ path: '/campaigns/:id', element: <CampaignPage /> }], `/campaigns/${ID}`, (c) =>
    c.setQueryData(['me'], meAs(role)),
  );
  return sent;
}

describe('CampaignPage', () => {
  it('saves only the settings that changed, and checks them before sending', async () => {
    const sent = open('campaign_manager', detail());
    const subject = await screen.findByRole('textbox', { name: 'Subject' });
    expect(screen.getByText('All changes saved')).toBeInTheDocument();
    fireEvent.change(subject, { target: { value: 'Hello {{contact.first_name|there}}' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Sender email' }), {
      target: { value: 'not an address' },
    });
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    expect(screen.getByText('Enter a valid email address')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: 'Sender email' }), {
      target: { value: 'news@acme.example' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      key: 'patch',
      body: { subject: 'Hello {{contact.first_name|there}}' },
    });
  });

  it('saves the tracking settings', async () => {
    const sent = open('campaign_manager', detail());
    fireEvent.click(await screen.findByLabelText(/Track clicks/));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ key: 'patch', body: { trackClicks: false } });
  });

  it('shows checks, and asks for confirmation of the recipient count before sending', async () => {
    const sent = open('campaign_manager', detail());
    expect(await screen.findByText('acme.example is not verified yet.')).toBeInTheDocument();
    expect(screen.getByText('Ready to send.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Send campaign…' }));
    const dialog = screen.getByRole('dialog', { name: 'Send this campaign?' });
    const send = within(dialog).getByRole('button', { name: 'Send now' });
    expect(send).toBeDisabled();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Yes, send to 2 people' }));
    fireEvent.click(send);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ key: 'schedule', body: { sendAt: 'now', confirmRecipients: 2 } });
  });

  it('cannot be sent while the checks have errors', async () => {
    open('campaign_manager', detail(), {
      ready: false,
      issues: [
        {
          severity: 'error',
          field: 'subject',
          code: 'SUBJECT_MISSING',
          message: 'Enter a subject line.',
        },
      ],
      recipients: 2,
      leftOut: 0,
    });
    // Shown in the checks and beside the field.
    expect(await screen.findAllByText('Enter a subject line.')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Send campaign…' })).toBeDisabled();
  });

  it('sends a test to the chosen members', async () => {
    const sent = open('campaign_manager', detail());
    const box = await screen.findByRole('checkbox', { name: 'Me (me@example.com)' });
    expect(box).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Send test' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ key: 'test', body: { userIds: ['u1'] } });
    expect(await screen.findByText(/29 more tests can be sent this hour/)).toBeInTheDocument();
  });

  it('is read-only once scheduled, and for members who cannot edit campaigns', async () => {
    // Always ahead: a fixed date passed on 2027-01-01 and failed this test (AUD-612).
    const inAnHour = new Date(Date.now() + 3_600_000).toISOString();
    open('campaign_manager', detail({ status: 'scheduled', scheduledAt: inAnHour }));
    expect(await screen.findByText(/Unschedule it to make changes/)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Subject' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /Send campaign/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View email' })).toBeInTheDocument();
  });

  it('shows nothing to change to analysts', async () => {
    open('analyst', detail());
    expect(await screen.findByRole('textbox', { name: 'Subject' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Send test' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Send campaign/ })).not.toBeInTheDocument();
  });

  it('shows the new count when recipients changed, and asks for confirmation again', async () => {
    let checks = 0;
    const sent = open('campaign_manager', detail(), ready, {
      [`GET /api/campaigns/${ID}/check`]: () => {
        checks += 1;
        return { status: 200, body: checks === 1 ? ready : { ...ready, recipients: 3 } };
      },
      [`POST /api/campaigns/${ID}/schedule`]: (body) => {
        sent.push({ key: 'schedule', body });
        return sent.length === 1
          ? {
              status: 409,
              body: {
                error: {
                  code: 'RECIPIENTS_CHANGED',
                  message: 'The number of recipients changed to 3. Check it and confirm again.',
                },
              },
            }
          : { status: 200, body: { status: 'scheduled', scheduledAt: new Date().toISOString() } };
      },
    });
    await screen.findByText('Ready to send.');
    fireEvent.click(screen.getByRole('button', { name: 'Send campaign…' }));
    const dialog = screen.getByRole('dialog', { name: 'Send this campaign?' });
    expect(within(dialog).getByText(/pause or cancel it while it sends/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Yes, send to 2 people' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send now' }));
    expect(await within(dialog).findByText(/changed to 3/)).toBeInTheDocument();
    // The new count, unconfirmed.
    const again = await within(dialog).findByRole('checkbox', { name: 'Yes, send to 3 people' });
    expect(again).not.toBeChecked();
    expect(within(dialog).getByRole('button', { name: 'Send now' })).toBeDisabled();
    fireEvent.click(again);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send now' }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual({ key: 'schedule', body: { sendAt: 'now', confirmRecipients: 3 } });
  });

  it('offers a copy to try again when a campaign was not sent', async () => {
    const copied: unknown[] = [];
    open(
      'campaign_manager',
      detail({ status: 'failed', failureReason: 'Not sent: no audience.' }),
      ready,
      {
        [`POST /api/campaigns/${ID}/duplicate`]: (body) => {
          copied.push(body);
          return { status: 201, body: { id: '55555555-5555-4555-8555-555555555555' } };
        },
      },
    );
    expect(await screen.findByText('Not sent: no audience.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate to try again' }));
    await waitFor(() => expect(copied).toHaveLength(1));
  });
});

const progress = (over: Partial<CampaignDelivery> = {}): CampaignDelivery => ({
  total: 5,
  pending: 2,
  held: 0,
  sending: 0,
  sent: 2,
  failed: 1,
  skipped: 0,
  delivered: 1,
  bounced: 0,
  complained: 0,
  unsubscribed: 0,
  startedAt: '2026-12-19T09:00:00Z',
  completedAt: null,
  pausedAt: null,
  pauseReason: null,
  ...over,
});

const entry = (id: number, over: Partial<CampaignRecipientEntry> = {}): CampaignRecipientEntry => ({
  id,
  contact: { id: `c${id}`, email: `person${id}@example.org`, name: '' },
  status: 'sent',
  failure: null,
  attempts: 1,
  sentAt: '2026-12-19T09:01:00Z',
  deliveredAt: null,
  bouncedAt: null,
  bounceType: null,
  complainedAt: null,
  unsubscribedAt: null,
  ...over,
});

describe('CampaignPage delivery', () => {
  const sending = detail({
    status: 'sending',
    recipientCount: 5,
    queuedAt: '2026-12-19T09:00:00Z',
    delivery: progress(),
  });

  it('shows progress and the delivery log, and lets senders pause', async () => {
    const sent = open('campaign_manager', sending, ready, {
      [`GET /api/campaigns/${ID}/recipients`]: () => ({
        status: 200,
        body: {
          recipients: [
            entry(1, { deliveredAt: '2026-12-19T09:02:00Z' }),
            entry(2, { status: 'failed', failure: 'refused_by_provider', sentAt: null }),
          ],
          next: 2,
        },
      }),
      [`GET /api/campaigns/${ID}/recipients?after=2`]: () => ({
        status: 200,
        body: { recipients: [entry(3, { contact: null })], next: null },
      }),
      [`GET /api/campaigns/${ID}/recipients?status=failed`]: () => ({
        status: 200,
        body: {
          recipients: [
            entry(2, { status: 'failed', failure: 'refused_by_provider', sentAt: null }),
          ],
          next: null,
        },
      }),
      [`POST /api/campaigns/${ID}/pause`]: (body) => {
        sent.push({ key: 'pause', body });
        return { status: 204 };
      },
    });
    expect(await screen.findByText('Sending: 2 of 5 sent so far.')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Delivery progress' })).toHaveAttribute(
      'aria-valuenow',
      '60',
    );
    expect(await screen.findByText('person1@example.org')).toBeInTheDocument();
    expect(screen.getByText(/The email provider refused this message/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(await screen.findByText('Deleted contact')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'Show' }), {
      target: { value: 'failed' },
    });
    await waitFor(() => expect(screen.queryByText('person1@example.org')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(sent.map((s) => s.key)).toContain('pause'));
  });

  it('explains an automatic pause and resumes', async () => {
    const sent = open(
      'campaign_manager',
      detail({
        status: 'paused',
        recipientCount: 5,
        queuedAt: '2026-12-19T09:00:00Z',
        delivery: progress({
          pauseReason: 'Paused: the email provider refused to send (smtp_eauth).',
        }),
      }),
      ready,
      {
        [`GET /api/campaigns/${ID}/recipients`]: () => ({
          status: 200,
          body: { recipients: [], next: null },
        }),
        [`POST /api/campaigns/${ID}/resume`]: (body) => {
          sent.push({ key: 'resume', body });
          return { status: 204 };
        },
      },
    );
    expect(await screen.findByText(/refused to send \(smtp_eauth\)/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pause' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(sent.map((s) => s.key)).toContain('resume'));
  });

  it('says who was never sent to when a campaign is cancelled part-way', async () => {
    open(
      'campaign_manager',
      detail({
        status: 'cancelled',
        recipientCount: 5,
        queuedAt: '2026-12-19T09:00:00Z',
        cancelledAt: '2026-12-19T09:05:00Z',
        delivery: progress(),
      }),
      ready,
      {
        [`GET /api/campaigns/${ID}/recipients`]: () => ({
          status: 200,
          body: {
            recipients: [entry(1), entry(4, { status: 'pending', sentAt: null })],
            next: null,
          },
        }),
      },
    );
    expect(await screen.findByText('Never sent', { selector: 'dt' })).toBeInTheDocument();
    // ("Waiting" stays as a filter option for the log.)
    expect(screen.queryByText('Waiting', { selector: 'dt' })).not.toBeInTheDocument();
    expect(await screen.findByText('Never sent: the campaign stopped first')).toBeInTheDocument();
    expect(screen.getAllByText('Never sent')).toHaveLength(2); // the count and the badge
  });

  it('shows the result to read-only members without the controls', async () => {
    open(
      'read_only',
      detail({
        status: 'completed',
        recipientCount: 5,
        queuedAt: '2026-12-19T09:00:00Z',
        completedAt: '2026-12-19T09:10:00Z',
        delivery: progress({ pending: 0, sent: 4, completedAt: '2026-12-19T09:10:00Z' }),
      }),
      {
        ready: false,
        issues: [
          {
            severity: 'error',
            field: 'subject',
            code: 'SUBJECT_MISSING',
            message: 'Enter a subject line.',
          },
        ],
        recipients: 2,
        leftOut: 0,
      },
      {
        [`GET /api/campaigns/${ID}/recipients`]: () => ({
          status: 200,
          body: { recipients: [entry(1)], next: null },
        }),
      },
    );
    expect(await screen.findByText(/Sent to 4 of 5 recipients/)).toBeInTheDocument();
    // Pre-send checks no longer apply once it has been sent.
    expect(screen.queryByText('Ready to send.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Check again' })).not.toBeInTheDocument();
    expect(
      screen.getByText(/It can be edited only while the campaign is a draft/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pause' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Cancel campaign/ })).not.toBeInTheDocument();
    expect(await screen.findByText('person1@example.org')).toBeInTheDocument();
    // The report, with estimates labelled; read-only members cannot export addresses.
    const card = await screen.findByRole('region', { name: 'Report' });
    await within(card).findByText('Opened (estimated)');
    expect(within(card).getByText('Opened (estimated)')).toBeInTheDocument();
    expect(within(card).getByText('42.0%')).toBeInTheDocument();
    expect(within(card).getByText('Your provider does not report deliveries')).toBeInTheDocument();
    expect(within(card).getByText('https://example.com/read')).toBeInTheDocument();
    expect(within(card).getByText('Apple Mail')).toBeInTheDocument();
    expect(within(card).getByRole('img', { name: /per hour after sending/ })).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: 'Export report' })).toHaveAttribute(
      'href',
      `/api/campaigns/${ID}/report.csv`,
    );
    expect(
      within(card).queryByRole('link', { name: /recipient activity/ }),
    ).not.toBeInTheDocument();
    // The checks are not run once it has been sent, so no stale issue shows beside a field
    // (by now a check requested on mount would have answered).
    expect(screen.queryByText('Enter a subject line.')).not.toBeInTheDocument();
  });
});

describe('A/B tests (ADR-0027)', () => {
  it('sets up versions of the subject, and saves the whole test', async () => {
    const sent = open('campaign_manager', detail(), {
      ...ready,
      ready: false,
      issues: [
        {
          severity: 'error',
          field: 'abTest',
          code: 'AB_TOO_FEW',
          message: 'Each version would go to 1 person.',
        },
      ],
    });
    fireEvent.click(
      await screen.findByRole('checkbox', { name: 'Test other subject lines on a sample first' }),
    );
    expect(screen.getByText(/Version A is the subject and sender name above/)).toHaveTextContent(
      '“Hello” from Acme',
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Version B subject' }), {
      target: { value: 'Last chance' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add version C' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Version C subject' }), {
      target: { value: 'Only today' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Version C sender name (optional)' }), {
      target: { value: 'Ann at Acme' },
    });
    expect(screen.queryByRole('button', { name: 'Add version D' })).toBeNull();
    fireEvent.change(screen.getByRole('combobox', { name: 'Test on' }), {
      target: { value: '30' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Pick the winner by' }), {
      target: { value: 'clicks' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Choose after' }), {
      target: { value: '24' },
    });
    // The check's A/B issue shows with the test.
    const group = screen.getByRole('group', { name: 'A/B test' });
    expect(
      await within(group).findByText('Each version would go to 1 person.'),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(sent.filter((s) => s.key === 'patch')).toHaveLength(1));
    expect(sent.find((s) => s.key === 'patch')!.body).toEqual({
      abTest: {
        versions: [
          { subject: 'Last chance', fromName: '' },
          { subject: 'Only today', fromName: 'Ann at Acme' },
        ],
        testPercent: 30,
        metric: 'clicks',
        waitHours: 24,
      },
    });
  });

  it('shows each version’s rates in the sample, and lets a sender choose the winner', async () => {
    const campaign = detail({
      status: 'sending',
      queuedAt: '2026-12-18T10:00:00Z',
      recipientCount: 400,
      delivery: progress({ total: 400, pending: 0, held: 300, sent: 100 }),
      abTest: {
        versions: [{ subject: 'Last chance', fromName: '' }],
        testPercent: 25,
        metric: 'opens',
        waitHours: 4,
        decideAt: '2026-12-18T14:00:00Z',
        decidedAt: null,
        winner: null,
        winnerChosenByPerson: false,
        results: [
          { recipients: 50, sent: 50, opened: 10, clicked: 1 },
          { recipients: 50, sent: 50, opened: 15, clicked: 4 },
        ],
      },
    });
    const sent = open('campaign_manager', campaign, ready, {
      [`POST /api/campaigns/${ID}/ab-winner`]: (body) => {
        sent.push({ key: 'winner', body });
        return { status: 204, body: {} };
      },
      [`GET /api/campaigns/${ID}/recipients`]: () => ({
        status: 200,
        body: { recipients: [], nextCursor: null },
      }),
    });
    const table = await screen.findByRole('table', { name: /Results of each version/ });
    const rows = within(table).getAllByRole('row');
    expect(rows[1]).toHaveTextContent('AHelloFrom Acme5020%2%');
    expect(rows[2]).toHaveTextContent('BLast chanceFrom Acme5030%8%');
    expect(screen.getByText(/Testing on 25% of recipients/)).toBeInTheDocument();
    expect(screen.getByText('Waiting', { selector: 'dt' }).nextSibling).toHaveTextContent('300');

    fireEvent.click(within(rows[2]!).getByRole('button', { name: 'Choose B' }));
    fireEvent.click(within(rows[2]!).getByRole('button', { name: 'Send B to everyone' }));
    await waitFor(() => expect(sent.find((s) => s.key === 'winner')?.body).toEqual({ version: 1 }));
  });

  it('names the winner, and offers no choice once decided or to someone who cannot send', async () => {
    const decided = {
      versions: [{ subject: 'Last chance', fromName: 'Bea' }],
      testPercent: 25,
      metric: 'clicks' as const,
      waitHours: 4,
      decideAt: '2026-12-18T14:00:00Z',
      decidedAt: '2026-12-18T14:00:00Z',
      winner: 1,
      winnerChosenByPerson: false,
      results: [
        { recipients: 50, sent: 50, opened: 10, clicked: 1 },
        { recipients: 50, sent: 50, opened: 15, clicked: 4 },
      ],
    };
    open(
      'campaign_manager',
      detail({
        status: 'completed',
        queuedAt: '2026-12-18T10:00:00Z',
        delivery: progress({ total: 400, pending: 0, sent: 400 }),
        abTest: decided,
      }),
      ready,
      {
        [`GET /api/campaigns/${ID}/recipients`]: () => ({
          status: 200,
          body: { recipients: [], nextCursor: null },
        }),
      },
    );
    expect(await screen.findByText(/Version B won on/)).toBeInTheDocument();
    expect(screen.getByText('Winner')).toBeInTheDocument();
    expect(screen.getByText('From Bea')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Choose/ })).toBeNull();
  });
});

describe('transactional emails (ADR-0028)', () => {
  const transactional = (over: Partial<CampaignDetail> = {}) =>
    detail({
      kind: 'transactional',
      audience: null,
      dataFields: ['order_id'],
      subject: 'Your order {{data.order_id}}',
      ...over,
    });
  const noAudience: CampaignCheck = { ready: true, issues: [], recipients: null, leftOut: null };

  it('has data fields instead of recipients, shows the API request, and starts', async () => {
    const sent = open('campaign_manager', transactional(), noAudience, {
      [`POST /api/campaigns/${ID}/start`]: (body) => {
        sent.push({ key: 'start', body });
        return { status: 200, body: { status: 'sending' } };
      },
    });
    const fields = await screen.findByRole('list', { name: 'Data fields' });
    expect(within(fields).getByText('data.order_id')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Audience' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Test other subject lines/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Send campaign/ })).not.toBeInTheDocument();
    const request = screen.getByLabelText('Example request');
    expect(request.textContent).toContain(`/api/v1/transactional/${ID}/send`);
    expect(request.textContent).toContain('"order_id":"…"');

    // A field is added once, with a valid key.
    const input = screen.getByRole('textbox', { name: 'New data field' });
    fireEvent.change(input, { target: { value: 'Order Total' } });
    expect(screen.getByRole('button', { name: 'Add field' })).toBeDisabled();
    fireEvent.change(input, { target: { value: 'order_id' } });
    expect(screen.getByText('Already a data field')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'total' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add field' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ key: 'patch', body: { dataFields: ['order_id', 'total'] } });

    fireEvent.click(screen.getByRole('button', { name: 'Start sending…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Start this transactional email?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(sent.map((s) => s.key)).toContain('start'));
  });

  it('is locked while live', async () => {
    open(
      'campaign_manager',
      transactional({
        status: 'sending',
        delivery: progress({ sent: 4, total: 4 }),
      }),
      noAudience,
      {
        [`GET /api/campaigns/${ID}/recipients`]: () => ({
          status: 200,
          body: { recipients: [], next: null },
        }),
      },
    );
    expect(
      await screen.findByText(/Live: each request through the API is sent/),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Subject' })).toBeDisabled();
  });

  it('can be changed while paused', async () => {
    open(
      'campaign_manager',
      transactional({
        status: 'paused',
        delivery: progress({ sent: 4, total: 5 }),
      }),
      noAudience,
      {
        [`GET /api/campaigns/${ID}/recipients`]: () => ({
          status: 200,
          body: { recipients: [], next: null },
        }),
      },
    );
    expect(
      await screen.findByText(/requests are kept and sent when it is resumed/),
    ).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Subject' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Resume' })).toBeInTheDocument();
  });

  it('cannot start while the checks have errors', async () => {
    open('campaign_manager', transactional(), {
      ready: false,
      issues: [
        {
          severity: 'error',
          field: 'subject',
          code: 'SUBJECT_MISSING',
          message: 'Add a subject.',
        },
      ],
      recipients: null,
      leftOut: null,
    });
    const startButton = await screen.findByRole('button', { name: 'Start sending…' });
    expect(startButton).toBeDisabled();
  });

  it('cannot be changed while Mailora resumes it by itself', async () => {
    open(
      'campaign_manager',
      transactional({
        status: 'paused',
        pauseCause: 'plan_limit',
        delivery: progress({
          sent: 4,
          total: 5,
          pauseReason: 'Paused: no emails left this month.',
        }),
      }),
      noAudience,
      {
        [`GET /api/campaigns/${ID}/recipients`]: () => ({
          status: 200,
          body: { recipients: [], next: null },
        }),
      },
    );
    expect(await screen.findByText(/sent once it resumes by itself/)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Subject' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Stop for good' })).toBeInTheDocument();
  });
});

describe('RSS campaigns (ADR-0029)', () => {
  const settings = {
    feedUrl: 'https://blog.example/feed.xml',
    frequency: 'weekly' as const,
    weekday: 1,
    hour: 9,
    timeZone: 'UTC',
    maxItems: 5,
  };
  const rss = (over: Partial<CampaignDetail> = {}) =>
    detail({
      kind: 'rss',
      rss: {
        settings,
        nextCheckAt: null,
        lastCheckedAt: null,
        lastError: null,
        issues: [],
        issueCount: 0,
      },
      ...over,
    });

  it('has a feed and a schedule, no A/B test, and starts', async () => {
    const sent = open('campaign_manager', rss(), ready, {
      [`POST /api/campaigns/${ID}/start`]: (body) => {
        sent.push({ key: 'start', body });
        return { status: 200, body: { status: 'sending' } };
      },
    });
    const feed = await screen.findByRole('textbox', { name: 'Feed address' });
    expect(feed).toHaveValue('https://blog.example/feed.xml');
    expect(screen.getByRole('combobox', { name: 'Audience' })).toBeInTheDocument();
    expect(screen.queryByText(/Test other subject lines/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Send campaign/ })).not.toBeInTheDocument();
    expect(screen.getByText(/Each email sent with new posts appears here/)).toBeInTheDocument();

    fireEvent.change(screen.getByRole('combobox', { name: 'How often' }), {
      target: { value: 'daily' },
    });
    expect(screen.queryByRole('combobox', { name: 'On' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'At' }), { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      key: 'patch',
      body: { rss: { ...settings, frequency: 'daily', hour: 7 } },
    });

    expect(screen.getByText(/Every Monday at 09:00 \(UTC\)/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Start this RSS campaign?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(sent.map((s) => s.key)).toContain('start'));
  });

  it('shows when it checks, the last error and its issues while active', async () => {
    open(
      'campaign_manager',
      rss({
        status: 'sending',
        rss: {
          settings,
          nextCheckAt: '2027-01-11T09:00:00Z',
          lastCheckedAt: '2027-01-04T09:00:00Z',
          lastError: 'The feed could not be read: The address replied HTTP 500.',
          issues: [
            {
              ...detail({
                id: '88888888-8888-4888-8888-888888888888',
                name: 'Blog digest · 4 Jan 2027',
              }),
              status: 'completed',
            },
          ],
          issueCount: 3,
        },
      }),
    );
    expect(
      await screen.findByText(/Active: the feed is checked every Monday at 09:00 \(UTC\)/),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop for good' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Feed address' })).toBeDisabled();
    expect(screen.getByText(/HTTP 500/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Blog digest · 4 Jan 2027' })).toHaveAttribute(
      'href',
      '/app/campaigns/88888888-8888-4888-8888-888888888888',
    );
    expect(screen.getByText('Showing the latest 1 of 3.')).toBeInTheDocument();
  });

  it('links an issue to its RSS campaign', async () => {
    open(
      'campaign_manager',
      detail({
        status: 'completed',
        rssParent: { id: '99999999-9999-4999-8999-999999999999', name: 'Blog digest' },
      }),
    );
    expect(await screen.findByRole('link', { name: 'Blog digest' })).toHaveAttribute(
      'href',
      '/app/campaigns/99999999-9999-4999-8999-999999999999',
    );
  });
});
