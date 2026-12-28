import { fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderRoutes } from '../../test-utils';
import { sparkColumns } from '../analytics/parts';
import { meAs } from '../contacts/fixtures.test-helpers';
import { QuickSearch } from './QuickSearch';
import { findDestinations } from './nav';

afterEach(() => vi.unstubAllGlobals());

describe('findDestinations', () => {
  it('matches names and keywords, and only pages the person may open', () => {
    const owner = meAs('owner').activeOrganisation!.permissions;
    expect(findDestinations('dkim', owner).map((d) => d.to)).toContain('/app/deliverability');
    expect(findDestinations('invoices', owner).map((d) => d.to)).toContain('/app/settings/billing');
    expect(findDestinations('zzz', owner)).toEqual([]);
    expect(findDestinations('', []).every((d) => !d.permission)).toBe(true);
  });
});

describe('sparkColumns', () => {
  it('sums a long period into the columns without losing any', () => {
    const columns = sparkColumns(Array<number>(90).fill(1), 14);
    expect(columns).toHaveLength(14);
    expect(columns.reduce((a, b) => a + b, 0)).toBe(90);
    expect(sparkColumns([1, 2], 14)).toEqual([1, 2]);
  });
});

describe('QuickSearch', () => {
  it('opens the marked page with the keyboard', async () => {
    const onClose = vi.fn();
    renderRoutes(
      [
        { path: '/', element: <QuickSearch onClose={onClose} /> },
        { path: '/app/deliverability', element: <p>Deliverability page</p> },
      ],
      '/',
      (client) => client.setQueryData(['me'], meAs('owner')),
    );
    const field = await screen.findByRole('combobox', { name: 'Search pages' });
    fireEvent.change(field, { target: { value: 'nothing like this' } });
    expect(screen.getByRole('status')).toHaveTextContent('No page matches');
    fireEvent.change(field, { target: { value: 'dkim' } });
    expect(screen.getByRole('option', { selected: true })).toHaveTextContent('Deliverability');
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(onClose).toHaveBeenCalled();
    expect(await screen.findByText('Deliverability page')).toBeInTheDocument();
  });

  it('opens the documentation in a new tab', async () => {
    const opened = vi.fn();
    vi.stubGlobal('open', opened);
    renderRoutes([{ path: '/', element: <QuickSearch onClose={vi.fn()} /> }], '/', (client) =>
      client.setQueryData(['me'], meAs('read_only')),
    );
    const field = await screen.findByRole('combobox', { name: 'Search pages' });
    fireEvent.change(field, { target: { value: 'documentation' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(opened).toHaveBeenCalledWith('/docs/', '_blank', 'noopener');
  });
});
