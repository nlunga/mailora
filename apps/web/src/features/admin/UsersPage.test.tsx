import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AdminUserRow } from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../test-utils';
import UsersPage from './UsersPage';

/** The super-admin Users page (AUD-373): lock, unlock, sign out, two-factor reset. */
const user = (over: Partial<AdminUserRow>): AdminUserRow => ({
  id: 'u2',
  name: 'Ann',
  email: 'ann@example.org',
  emailVerified: true,
  locked: false,
  createdAt: '2026-12-01T10:00:00Z',
  organisations: 1,
  lastSeenAt: null,
  isAdmin: false,
  mfaEnabled: false,
  ...over,
});

function open(rows: AdminUserRow[]) {
  const sent: Array<{ key: string; body: unknown }> = [];
  const record =
    (key: string, status = 204) =>
    (body: unknown) => {
      sent.push({ key, body });
      return { status, body: status === 200 ? { sessionsEnded: 2 } : undefined };
    };
  routeFetch({
    'GET /api/admin/users': () => ({ status: 200, body: { data: rows, nextCursor: null } }),
    'POST /api/admin/users/u2/lock': record('lock u2'),
    'POST /api/admin/users/u3/lock': record('lock u3'),
    'POST /api/admin/users/u2/sign-out': record('sign-out u2', 200),
    'POST /api/admin/users/u3/mfa-reset': record('mfa-reset u3'),
  });
  renderRoutes([{ path: '/admin/users', element: <UsersPage /> }], '/admin/users');
  return { sent };
}

const row = async (email: string) =>
  (await screen.findByText(email)).closest('tr') as HTMLTableRowElement;

async function confirmWith(confirm: string, reason = 'Checked by phone') {
  const dialog = await screen.findByRole('dialog');
  fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: reason } });
  fireEvent.click(within(dialog).getByRole('button', { name: confirm }));
}

afterEach(() => vi.unstubAllGlobals());

describe('admin UsersPage', () => {
  it('locks and unlocks with a reason, and signs a user out everywhere', async () => {
    const { sent } = open([
      user({}),
      user({ id: 'u3', name: 'Ben', email: 'ben@example.org', locked: true }),
    ]);
    const ann = await row('ann@example.org');
    fireEvent.click(within(ann).getByRole('button', { name: 'Lock' }));
    // A reason is required before the action is offered.
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'Lock' })).toBeDisabled();
    await confirmWith('Lock');
    await waitFor(() =>
      expect(sent).toContainEqual({
        key: 'lock u2',
        body: { locked: true, reason: 'Checked by phone' },
      }),
    );

    const ben = await row('ben@example.org');
    expect(within(ben).getByText('locked')).toBeInTheDocument();
    fireEvent.click(within(ben).getByRole('button', { name: 'Unlock' }));
    await confirmWith('Unlock');
    await waitFor(() =>
      expect(sent).toContainEqual({
        key: 'lock u3',
        body: { locked: false, reason: 'Checked by phone' },
      }),
    );

    fireEvent.click(within(await row('ann@example.org')).getByRole('button', { name: 'Sign out' }));
    await confirmWith('Sign out everywhere');
    await waitFor(() =>
      expect(sent).toContainEqual({ key: 'sign-out u2', body: { reason: 'Checked by phone' } }),
    );
  });

  it('offers a two-factor reset only for users who have it on, and none of the actions for administrators (AUD-400)', async () => {
    const { sent } = open([
      user({}),
      user({ id: 'u3', name: 'Ben', email: 'ben@example.org', mfaEnabled: true }),
      user({ id: 'u4', name: 'Root', email: 'root@example.org', isAdmin: true, mfaEnabled: true }),
    ]);
    const ann = await row('ann@example.org');
    expect(within(ann).queryByRole('button', { name: 'Reset two-factor' })).not.toBeInTheDocument();
    expect(within(ann).queryByText('two-factor')).not.toBeInTheDocument();
    const ben = await row('ben@example.org');
    expect(within(ben).getByText('two-factor')).toBeInTheDocument();
    const root = await row('root@example.org');
    expect(within(root).queryAllByRole('button')).toHaveLength(0);

    fireEvent.click(within(ben).getByRole('button', { name: 'Reset two-factor' }));
    await confirmWith('Turn off two-factor sign-in');
    await waitFor(() =>
      expect(sent).toContainEqual({ key: 'mfa-reset u3', body: { reason: 'Checked by phone' } }),
    );
    expect(
      await screen.findByText('ben@example.org: two-factor sign-in turned off.'),
    ).toBeInTheDocument();
  });
});
