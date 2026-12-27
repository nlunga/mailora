import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuditEntry, AuditPage } from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../test-utils';
import { meAs } from '../contacts/fixtures.test-helpers';
import AuditLogPage from './AuditLogPage';

afterEach(() => vi.unstubAllGlobals());

const entry = (over: Partial<AuditEntry> = {}): AuditEntry => ({
  id: 1,
  action: 'campaign.scheduled',
  label: 'Campaign scheduled',
  category: 'campaigns',
  actorKind: 'member',
  actor: { userId: 'u2', name: 'Olive', email: 'olive@example.com' },
  apiKeyName: null,
  byStaff: false,
  targetType: 'campaign',
  targetId: 'c1',
  metadata: { name: 'December news', recipients: 1200, tracked: true, nested: { a: 1 } },
  ipAddress: '203.0.113.7',
  createdAt: '2026-12-20T10:00:00Z',
  ...over,
});

const members = {
  status: 200,
  body: {
    members: [
      { userId: 'u2', name: 'Olive', email: 'olive@example.com', role: 'owner', joinedAt: '' },
    ],
    nextCursor: null,
  },
};

describe('audit log page', () => {
  it('lists entries with who, what, details and address, and loads older ones', async () => {
    const first: AuditPage = {
      items: [
        entry(),
        entry({
          id: 2,
          action: 'admin.organisation_suspended',
          label: 'Organisation suspended by Mailora staff',
          category: 'staff',
          actorKind: 'staff',
          actor: null,
          byStaff: true,
          metadata: {},
          ipAddress: null,
        }),
      ],
      nextCursor: 'next',
    };
    routeFetch({
      'GET /api/organisation/audit': () => ({ status: 200, body: first }),
      'GET /api/organisation/audit?cursor=next': () => ({
        status: 200,
        body: { items: [entry({ id: 3, label: 'Contacts imported' })], nextCursor: null },
      }),
      'GET /api/organisation/members': () => members,
    });
    renderRoutes([{ path: '/', element: <AuditLogPage /> }], '/', (c) =>
      c.setQueryData(['me'], meAs('admin')),
    );
    const table = await screen.findByRole('table', { name: /Audit log entries/ });
    const row = within(table).getByText('Campaign scheduled').closest('tr')!;
    expect(within(row).getByText('Olive')).toBeInTheDocument();
    expect(within(row).getByText('203.0.113.7')).toBeInTheDocument();
    expect(within(row).getByText('December news')).toBeInTheDocument();
    expect(within(row).getByText('1200')).toBeInTheDocument();
    expect(within(row).getByText('yes')).toBeInTheDocument();
    // Nested details are left out rather than shown as [object Object].
    expect(within(row).queryByText('nested')).toBeNull();
    const staff = within(table).getByText('Organisation suspended by Mailora staff').closest('tr')!;
    expect(within(staff).getByText('Mailora staff')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Older entries' }));
    expect(await within(table).findByText('Contacts imported')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Older entries' })).toBeNull();
  });

  it('names who did it for each kind of actor, without details for former members', async () => {
    const page: AuditPage = {
      items: [
        entry({
          id: 1,
          label: 'By key',
          actorKind: 'api_key',
          actor: null,
          apiKeyName: 'Shop sync',
        }),
        entry({ id: 2, label: 'By form', actorKind: 'outside', actor: null }),
        entry({ id: 3, label: 'By Mailora', actorKind: 'system', actor: null, ipAddress: null }),
        entry({ id: 4, label: 'By former', actorKind: 'former_member', actor: null }),
        entry({ id: 5, label: 'Clashing details', metadata: { fooBar: 'one', foo_bar: 'two' } }),
      ],
      nextCursor: null,
    };
    routeFetch({
      'GET /api/organisation/audit': () => ({ status: 200, body: page }),
      'GET /api/organisation/members': () => members,
    });
    renderRoutes([{ path: '/', element: <AuditLogPage /> }], '/', (c) =>
      c.setQueryData(['me'], meAs('admin')),
    );
    const table = await screen.findByRole('table', { name: /Audit log entries/ });
    const rowOf = (label: string) => within(table).getByText(label).closest('tr')!;
    expect(within(rowOf('By key')).getByText('API key')).toBeInTheDocument();
    expect(within(rowOf('By key')).getByText('Shop sync')).toBeInTheDocument();
    expect(within(rowOf('By form')).getByText(/Not a member/)).toBeInTheDocument();
    expect(within(rowOf('By Mailora')).getByText('Mailora (automatic)')).toBeInTheDocument();
    expect(within(rowOf('By former')).getByText('A former member')).toBeInTheDocument();
    // Two details whose names read the same are both shown.
    expect(within(rowOf('Clashing details')).getByText('one')).toBeInTheDocument();
    expect(within(rowOf('Clashing details')).getByText('two')).toBeInTheDocument();
  });

  it('loads every page of members, and keeps a former member chosen in the address', async () => {
    routeFetch({
      'GET /api/organisation/audit?actorUserId=gone': () => ({
        status: 200,
        body: { items: [], nextCursor: null },
      }),
      'GET /api/organisation/members': () => ({
        status: 200,
        body: { ...members.body, nextCursor: 'more' },
      }),
      'GET /api/organisation/members?cursor=more': () => ({
        status: 200,
        body: {
          members: [
            { userId: 'u3', name: 'Zed', email: 'zed@example.com', role: 'admin', joinedAt: '' },
          ],
          nextCursor: null,
        },
      }),
    });
    renderRoutes([{ path: '/', element: <AuditLogPage /> }], '/?member=gone', (c) =>
      c.setQueryData(['me'], meAs('owner')),
    );
    expect(
      await screen.findByRole('option', { name: 'Zed (zed@example.com)' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Olive (olive@example.com)' })).toBeInTheDocument();
    expect(screen.getByLabelText('Member')).toHaveDisplayValue('A former member');
  });

  it('exports the log with the filters shown', async () => {
    const asked: unknown[] = [];
    routeFetch({
      'GET /api/organisation/audit?category=billing&from=2026-12-01': () => ({
        status: 200,
        body: { items: [], nextCursor: null },
      }),
      'GET /api/organisation/members': () => members,
      'POST /api/exports': (body) => {
        asked.push(body);
        return { status: 202, body: { id: 'e1' } };
      },
    });
    renderRoutes(
      [{ path: '/', element: <AuditLogPage /> }],
      '/?category=billing&from=2026-12-01',
      (c) => c.setQueryData(['me'], meAs('owner')),
    );
    await screen.findByText('Nothing matches these filters.');
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    expect(await screen.findByText(/Your export is being built/)).toBeInTheDocument();
    expect(asked).toEqual([
      { kind: 'audit', filters: { category: 'billing', from: '2026-12-01' } },
    ]);
  });

  it('filters by category, member and dates through the address', async () => {
    const fetch = routeFetch({
      'GET /api/organisation/audit': () => ({ status: 200, body: { items: [], nextCursor: null } }),
      'GET /api/organisation/audit?category=billing': () => ({
        status: 200,
        body: { items: [], nextCursor: null },
      }),
      'GET /api/organisation/audit?category=billing&actorUserId=u2': () => ({
        status: 200,
        body: { items: [], nextCursor: null },
      }),
      'GET /api/organisation/audit?category=billing&actorUserId=u2&from=2026-12-01': () => ({
        status: 200,
        body: { items: [entry()], nextCursor: null },
      }),
      'GET /api/organisation/members': () => members,
    });
    renderRoutes([{ path: '/', element: <AuditLogPage /> }], '/', (c) =>
      c.setQueryData(['me'], meAs('owner')),
    );
    expect(await screen.findByText('Nothing has been recorded yet.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Actions'), { target: { value: 'billing' } });
    expect(await screen.findByText('Nothing matches these filters.')).toBeInTheDocument();
    await screen.findByRole('option', { name: 'Olive (olive@example.com)' });
    fireEvent.change(screen.getByLabelText('Member'), { target: { value: 'u2' } });
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-12-01' } });
    expect(await screen.findByText('Campaign scheduled')).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith(
      '/api/organisation/audit?category=billing&actorUserId=u2&from=2026-12-01',
      expect.anything(),
    );
  });

  it('tells members without the permission who can see it, and asks for nothing', async () => {
    const fetch = routeFetch({});
    renderRoutes([{ path: '/', element: <AuditLogPage /> }], '/', (c) =>
      c.setQueryData(['me'], meAs('analyst')),
    );
    expect(
      await screen.findByText('Only owners and admins can see the audit log.'),
    ).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });
});
