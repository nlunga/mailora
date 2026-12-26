import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderRoutes, routeFetch } from '../../test-utils';
import { report } from '../analytics/fixtures.test-helpers';
import { meAs } from '../contacts/fixtures.test-helpers';
import { ReportCard } from './ReportCard';

afterEach(() => vi.unstubAllGlobals());

const ID = '77777777-7777-4777-8777-777777777777';

function show(timeline: Array<{ hour: string; opens: number; clicks: number }>) {
  routeFetch({
    [`GET /api/campaigns/${ID}/report`]: () => ({ status: 200, body: report({ timeline }) }),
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
