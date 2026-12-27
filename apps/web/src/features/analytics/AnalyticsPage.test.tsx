import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderRoutes, routeFetch } from '../../test-utils';
import { meAs } from '../contacts/fixtures.test-helpers';
import OverviewPage from '../shell/OverviewPage';
import AnalyticsPage from './AnalyticsPage';
import { CAMPAIGN_A, CAMPAIGN_B, CAMPAIGN_C, overview, row } from './fixtures.test-helpers';
import { delta } from './parts';
import { presetRange, rangeProblem } from './range';

afterEach(() => vi.unstubAllGlobals());

const q = (days: number) => {
  const r = presetRange(days);
  return `from=${r.from}&to=${r.to}`;
};

describe('dashboard', () => {
  it('shows key figures with changes, both charts with tables, campaigns and activity', async () => {
    const fetch = routeFetch({
      [`GET /api/analytics/overview?${q(30)}`]: () => ({ status: 200, body: overview() }),
      [`GET /api/analytics/overview?${q(7)}`]: () => ({ status: 200, body: overview() }),
    });
    renderRoutes([{ path: '/', element: <OverviewPage /> }], '/', (c) =>
      c.setQueryData(['me'], meAs('analyst')),
    );
    expect(await screen.findByRole('heading', { name: /Welcome,/ })).toBeInTheDocument();
    const figures = await screen.findByRole('region', { name: 'Key figures' });
    const open = within(figures).getByText('Open rate (estimated)').closest('div')!;
    expect(within(open).getByText('42.0%')).toBeInTheDocument();
    expect(within(open).getByText(/\+2\.0 pts/)).toBeInTheDocument();
    // A fall in bounces is good news.
    const bounce = within(figures).getByText('Bounce rate').closest('div')!;
    expect(
      within(bounce)
        .getByText(/−1\.0 pts/)
        .closest('p'),
    ).toHaveClass('text-success-700');
    const sent = within(figures).getByText('Emails sent').closest('div')!;
    expect(within(sent).getByText(/\+20%/)).toBeInTheDocument();

    expect(screen.getByRole('img', { name: /Emails sent, per day/ })).toBeInTheDocument();
    expect(
      screen.getByRole('img', { name: /People who opened and clicked, per day/ }),
    ).toBeInTheDocument();
    expect(screen.getAllByText('Show as a table')).toHaveLength(2);
    expect(screen.getAllByRole('link', { name: 'December news' })[0]).toHaveAttribute(
      'href',
      `/app/campaigns/${CAMPAIGN_A}`,
    );
    expect(screen.getByText('Campaign finished sending')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Date range'), { target: { value: '7' } });
    await vi.waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(`/api/analytics/overview?${q(7)}`, expect.anything()),
    );
  });

  it('shows automation activity with changes and the busiest automations', async () => {
    routeFetch({
      [`GET /api/analytics/overview?${q(30)}`]: () => ({
        status: 200,
        body: overview({
          automations: {
            current: { entered: 30, completed: 12, exited: 3, failed: 1 },
            previous: { entered: 20, completed: 12, exited: 0, failed: 2 },
            inProgress: 14,
            top: [
              {
                id: 'a1',
                name: 'Welcome series',
                status: 'active',
                entered: 25,
                completed: 10,
                emailsSent: 70,
                humanOpens: 40,
                humanClicks: 9,
              },
            ],
          },
        }),
      }),
    });
    renderRoutes([{ path: '/', element: <OverviewPage /> }], '/', (c) =>
      c.setQueryData(['me'], meAs('analyst')),
    );
    const figures = await screen.findByRole('region', { name: 'Automation figures' });
    const entered = within(figures).getByText('Contacts entered').closest('div')!;
    expect(within(entered).getByText('30')).toBeInTheDocument();
    expect(within(entered).getByText(/\+50%/)).toBeInTheDocument();
    // Fewer failures is good news.
    const failed = within(figures).getByText('Failed').closest('div')!;
    expect(within(failed).getByText(/−50%/).closest('p')).toHaveClass('text-success-700');
    expect(within(figures).getByText('3 left early')).toBeInTheDocument();
    const table = screen.getByRole('table', { name: 'Automations most contacts entered' });
    const welcome = within(table).getByRole('link', { name: 'Welcome series' });
    expect(welcome).toHaveAttribute('href', '/app/automations/a1');
    expect(within(welcome.closest('tr')!).getByText('40 · 9')).toBeInTheDocument();
  });

  it('still shows failures of older runs in a period no one entered', async () => {
    routeFetch({
      [`GET /api/analytics/overview?${q(30)}`]: () => ({
        status: 200,
        body: overview({
          automations: {
            current: { entered: 0, completed: 0, exited: 0, failed: 2 },
            previous: { entered: 0, completed: 0, exited: 0, failed: 0 },
            inProgress: 0,
            top: [],
          },
        }),
      }),
    });
    renderRoutes([{ path: '/', element: <OverviewPage /> }], '/', (c) =>
      c.setQueryData(['me'], meAs('analyst')),
    );
    const figures = await screen.findByRole('region', { name: 'Automation figures' });
    expect(
      within(within(figures).getByText('Failed').closest('div')!).getByText('2'),
    ).toBeInTheDocument();
  });

  it('says when no contact went through an automation', async () => {
    routeFetch({
      [`GET /api/analytics/overview?${q(30)}`]: () => ({ status: 200, body: overview() }),
    });
    renderRoutes([{ path: '/', element: <OverviewPage /> }], '/', (c) =>
      c.setQueryData(['me'], meAs('analyst')),
    );
    expect(
      await screen.findByText('No contacts went through an automation in this period.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Automation figures' })).toBeNull();
  });

  it('invites a new organisation to get started', async () => {
    const empty = overview();
    empty.current = { ...empty.current, sent: 0 };
    empty.previous = { ...empty.previous, sent: 0 };
    routeFetch({
      [`GET /api/analytics/overview?${q(30)}`]: () => ({
        status: 200,
        body: {
          ...empty,
          contacts: { total: 0, activeSubscribers: 0 },
          campaigns: [],
          activity: [],
        },
      }),
    });
    renderRoutes([{ path: '/', element: <OverviewPage /> }], '/', (c) =>
      c.setQueryData(['me'], meAs('owner')),
    );
    expect(await screen.findByText('Nothing to report yet')).toBeInTheDocument();
    expect(screen.getByText('No campaigns were sent in this period.')).toBeInTheDocument();
  });
});

describe('reports page', () => {
  it('lists performance, compares ticked campaigns, reports audiences and exports', async () => {
    routeFetch({
      [`GET /api/analytics/campaigns?${q(30)}`]: () => ({
        status: 200,
        body: {
          campaigns: [
            row(),
            row({
              id: CAMPAIGN_B,
              name: 'November news',
              rates: { ...row().rates, openRate: 0.3 },
            }),
            row({ id: CAMPAIGN_C, name: 'October news' }),
          ],
        },
      }),
      [`GET /api/analytics/audiences?${q(30)}`]: () => ({
        status: 200,
        body: {
          audiences: [
            {
              id: 'a1',
              name: 'Newsletter',
              subscribed: 1200,
              pending: 3,
              unsubscribed: 40,
              newSubscriptions: 35,
              unsubscribesInPeriod: 3,
              campaignsSent: 2,
              openRate: 0.4,
              clickRate: null,
            },
          ],
        },
      }),
    });
    renderRoutes([{ path: '/', element: <AnalyticsPage /> }], '/', (c) =>
      c.setQueryData(['me'], meAs('analyst')),
    );
    expect(await screen.findByRole('link', { name: 'November news' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Export CSV' })).toHaveAttribute(
      'href',
      `/api/analytics/campaigns.csv?${q(30)}`,
    );
    expect(screen.queryByRole('heading', { name: 'Comparison' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Compare December news'));
    fireEvent.click(screen.getByLabelText('Compare November news'));
    const cmp = (await screen.findByRole('heading', { name: 'Comparison' })).closest('div')!;
    const openRow = within(cmp).getByText('Open rate (estimated)').closest('tr')!;
    expect(within(openRow).getByText('best').closest('td')).toHaveTextContent('42.0%');
    // A tie marks no winner.
    const clickRow = within(cmp).getByText('Click rate (estimated)').closest('tr')!;
    expect(within(clickRow).queryByText('best')).not.toBeInTheDocument();

    const audience = (await screen.findByRole('rowheader', { name: 'Newsletter' })).closest('tr')!;
    expect(within(audience).getByText('1,200')).toBeInTheDocument();
    expect(within(audience).getByText('—')).toBeInTheDocument();
  });
});

describe('helpers', () => {
  it('describes changes and validates custom ranges', () => {
    expect(delta(0.42, 0.4, 'rate')).toEqual({ text: '+2.0 pts', direction: 'up' });
    expect(delta(120, 100, 'count')).toEqual({ text: '+20%', direction: 'up' });
    expect(delta(5, 0, 'count')).toBeNull();
    expect(delta(null, 0.4, 'rate')).toBeNull();
    expect(delta(0, 0, 'count')).toEqual({ text: 'no change', direction: 'flat' });
    expect(rangeProblem({ from: '2026-12-10', to: '2026-12-01' })).toMatch(/before/);
    expect(rangeProblem({ from: '2020-01-01', to: '2026-12-01' })).toMatch(/at most 366/);
    expect(rangeProblem({ from: '', to: '2026-12-01' })).toMatch(/Choose/);
    expect(rangeProblem({ from: '2026-12-01', to: '2026-12-10' })).toBeNull();
  });
});
