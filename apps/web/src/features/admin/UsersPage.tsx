import { useState } from 'react';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { PageHeader } from '../../components/ui/PageHeader';
import { Spinner } from '../../components/ui/Spinner';
import { TextField } from '../../components/ui/TextField';
import { useDebounced } from '../../lib/use-debounced';
import { timeAgo } from '../../lib/time';
import { AdminError } from './AdminLayout';
import { useLockUser, useSignOutUser, useUsers } from './api';
import { formatDate, ReasonDialog } from './shared';
import type { AdminUserRow } from '@mailora/shared';

type Action = { kind: 'lock' | 'unlock' | 'sign-out'; user: AdminUserRow };

export default function UsersPage() {
  const [search, setSearch] = useState('');
  const debounced = useDebounced(search.trim(), 300);
  const list = useUsers(debounced);
  const lock = useLockUser();
  const signOut = useSignOutUser();
  const [action, setAction] = useState<Action | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const rows = list.data?.pages.flatMap((p) => p.data) ?? [];
  const close = () => {
    setAction(null);
    lock.reset();
    signOut.reset();
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Users" description="Every Mailora account." />
      <TextField
        label="Search"
        placeholder="Email or name"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        className="sm:w-80"
      />
      {notice && (
        <p role="status" className="text-sm text-success-700">
          {notice}
        </p>
      )}
      {list.isError && <AdminError error={list.error} />}
      {list.isPending && <Spinner label="Loading" />}
      {list.data && rows.length === 0 && <p className="text-sm text-ink-500">No users match.</p>}
      {rows.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-ink-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-ink-200 bg-ink-50 text-xs text-ink-500">
              <tr>
                <th className="px-3 py-2 font-medium">User</th>
                <th className="px-3 py-2 font-medium">Organisations</th>
                <th className="px-3 py-2 font-medium">Last active</th>
                <th className="px-3 py-2 font-medium">Joined</th>
                <th className="px-3 py-2">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ink-100">
              {rows.map((u) => (
                <tr key={u.id}>
                  <td className="px-3 py-2">
                    <span className="font-medium text-ink-900">{u.name}</span>{' '}
                    {u.isAdmin && <Badge tone="brand">admin</Badge>}{' '}
                    {u.locked && <Badge tone="danger">locked</Badge>}{' '}
                    {!u.emailVerified && <Badge>unverified</Badge>}
                    <p className="text-xs text-ink-500">{u.email}</p>
                  </td>
                  <td className="px-3 py-2 tabular-nums">{u.organisations}</td>
                  <td className="px-3 py-2">{u.lastSeenAt ? timeAgo(u.lastSeenAt) : '—'}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{formatDate(u.createdAt)}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">
                    {!u.isAdmin && (
                      <>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setAction({ kind: 'sign-out', user: u })}
                        >
                          Sign out
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setAction({ kind: u.locked ? 'unlock' : 'lock', user: u })}
                        >
                          {u.locked ? 'Unlock' : 'Lock'}
                        </Button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {list.hasNextPage && (
        <Button
          variant="secondary"
          className="self-start"
          loading={list.isFetchingNextPage}
          onClick={() => void list.fetchNextPage()}
        >
          Load more
        </Button>
      )}

      {action && action.kind !== 'sign-out' && (
        <ReasonDialog
          title={`${action.kind === 'lock' ? 'Lock' : 'Unlock'} ${action.user.email}?`}
          description={
            action.kind === 'lock'
              ? 'They are signed out everywhere and cannot sign in until unlocked.'
              : 'They can sign in again.'
          }
          confirmLabel={action.kind === 'lock' ? 'Lock' : 'Unlock'}
          danger={action.kind === 'lock'}
          pending={lock.isPending}
          error={lock.error?.message}
          onClose={close}
          onConfirm={(reason) =>
            lock.mutate(
              { userId: action.user.id, locked: action.kind === 'lock', reason },
              { onSuccess: close },
            )
          }
        />
      )}
      {action?.kind === 'sign-out' && (
        <ReasonDialog
          title={`Sign ${action.user.email} out?`}
          description="Ends every session they have. They can sign in again straight away (for example after a lost device)."
          confirmLabel="Sign out everywhere"
          pending={signOut.isPending}
          error={signOut.error?.message}
          onClose={close}
          onConfirm={(reason) =>
            signOut.mutate(
              { userId: action.user.id, reason },
              {
                onSuccess: (r) => {
                  setNotice(`${action.user.email}: ${r.sessionsEnded} session(s) ended.`);
                  close();
                },
              },
            )
          }
        />
      )}
    </div>
  );
}
