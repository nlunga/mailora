import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderRoutes, routeFetch } from '../../test-utils';
import { report } from '../analytics/fixtures.test-helpers';
import { meAs } from '../contacts/fixtures.test-helpers';
import { ReportCard } from './ReportCard';

afterEach(() => vi.unstubAllGlobals());

const ID = '77777777-7777-4777-8777-777777777777';

function show(
  timeline: Array<{ hour: string; opens: number; clicks: number }>,
  countries: Record<string, number> = {},
) {
  routeFetch({
    [`GET /api/campaigns/${ID}/report`]: () => ({
      status: 200,
      body: report({ timeline, countries }),
    }),
  });
  renderRoutes([{ path: '/', element: <ReportCard campaignId={ID} live={false} /> }], '/', (c) =>
    c.setQueryData(['me'], meAs('owner')),
  );
}

describe('ReportCard timeline', () => {
  it('marks the first hour, which a line cannot show on its own', async () => {
    show([{ hour: '2026-12-10T09:00:00.000Z', opens: 4, clicks: 2 }]);
    const chart = await screen.findByRole('img', { name: /per hour after sending/ });
    expect(within(chart).getByTestId('timeline-single-hour')).toBeInTheDocument();
  });

  it('draws lines, without markers, once there are two hours', async () => {
    show([
      { hour: '2026-12-10T09:00:00.000Z', opens: 4, clicks: 2 },
      { hour: '2026-12-10T10:00:00.000Z', opens: 1, clicks: 0 },
    ]);
    const chart = await screen.findByRole('img', { name: /per hour after sending/ });
    expect(within(chart).queryByTestId('timeline-single-hour')).not.toBeInTheDocument();
  });
});

describe('ReportCard countries (ADR-0033)', () => {
  it('shows the top countries by name, sums the rest, and credits DB-IP', async () => {
    const countries: Record<string, number> = { ZA: 40, DE: 12, US: 12 };
    for (const [i, code] of ['FR', 'NL', 'GB', 'KE', 'NG', 'BR', 'IN', 'JP', 'AU'].entries()) {
      countries[code] = 9 - i;
    }
    // A long tail of 50 single people: with JP and AU, 53 in all, more than
    // any one country, and still listed last.
    for (let i = 0; i < 50; i++)
      countries[(i < 26 ? 'X' : 'Y') + String.fromCharCode(65 + (i % 26))] = 1;
    show([], countries);
    const section = (await screen.findByRole('heading', { name: 'Countries (estimated)' }))
      .parentElement!;
    expect(within(section).getByText('South Africa')).toBeInTheDocument();
    expect(within(section).getByText('Germany')).toBeInTheDocument();
    // The 10 largest, then the rest together.
    const other = within(section).getByText('Other countries').closest('li')!;
    expect(within(other).getByText(/^53 ·/)).toBeInTheDocument();
    expect(within(section).getAllByRole('listitem').at(-1)).toBe(other);
    expect(within(section).queryByText('Japan')).not.toBeInTheDocument();
    expect(within(section).getAllByRole('listitem')).toHaveLength(11);
    const credit = screen.getByRole('link', {
      name: 'IP geolocation by DB-IP (opens in a new tab)',
    });
    expect(credit).toHaveAttribute('href', 'https://db-ip.com');
  });

  it('shows nothing about countries without any', async () => {
    show([]);
    await screen.findByText('Devices');
    expect(screen.queryByText('Countries (estimated)')).not.toBeInTheDocument();
    expect(screen.queryByText('IP geolocation by DB-IP')).not.toBeInTheDocument();
  });
});
