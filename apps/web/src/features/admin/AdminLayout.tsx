import { useState, type FormEvent } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { FullPageLoading, FullPageMessage } from '../../components/ui/FullPageState';
import { Logo } from '../../components/ui/Logo';
import { TextField } from '../../components/ui/TextField';
import { cn } from '../../lib/cn';
import { useSession } from '../auth/session';
import { useAdminSession, useEnterAdmin, useLeaveAdmin, useLiveEmail } from './api';
import { LiveEmailBanner } from './LiveEmailBanner';

const NAV = [
  { to: '/admin', label: 'Overview', end: true },
  { to: '/admin/monitoring', label: 'Monitoring' },
  { to: '/admin/organisations', label: 'Organisations' },
  { to: '/admin/users', label: 'Users' },
  { to: '/admin/plans', label: 'Plans' },
  { to: '/admin/settings', label: 'Settings' },
  { to: '/admin/audit', label: 'Audit log' },
];

/** The second step into the portal: a code from the administrator's authenticator app. */
function CodeForm() {
  const enter = useEnterAdmin();
  const [code, setCode] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    enter.mutate(code, { onError: () => setCode('') });
  };
  return (
    <div className="flex min-h-screen items-center justify-center bg-ink-50 px-4">
      <div className="w-full max-w-sm rounded-xl border border-ink-200 bg-white p-6 shadow-sm">
        <Logo />
        <h1 className="mt-6 text-xl font-semibold text-ink-900">Platform administration</h1>
        <p className="mt-1 text-sm text-ink-500">
          Enter the 6-digit code from your authenticator app. The session ends after 30 minutes
          without activity.
        </p>
        <form onSubmit={submit} className="mt-5 flex flex-col gap-4">
          <TextField
            label="Authenticator code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9 ]{6,7}"
            maxLength={7}
            autoFocus
            value={code}
            onChange={(e) => setCode(e.target.value)}
            error={enter.isError ? enter.error.message : undefined}
          />
          <Button
            type="submit"
            loading={enter.isPending}
            disabled={code.replace(/\s/g, '').length !== 6}
          >
            Continue
          </Button>
        </form>
        <Link to="/app" className="mt-4 inline-block text-sm text-brand-700 hover:underline">
          Back to Mailora
        </Link>
      </div>
    </div>
  );
}

/**
 * The admin portal (ADR-0017): separate from customer workspaces, reachable
 * only by platform administrators with a fresh authenticator code. The API
 * enforces all of this; the web app only decides what to show.
 */
export function AdminLayout() {
  const session = useAdminSession();

  if (session.isPending) return <FullPageLoading />;
  if (session.isError) {
    return (
      <FullPageMessage title="Could not reach Mailora">
        <Button variant="secondary" onClick={() => void session.refetch()}>
          Try again
        </Button>
      </FullPageMessage>
    );
  }
  // Not an administrator: the same page as any unknown address.
  if (!session.data.isAdmin) {
    return <FullPageMessage title="Page not found">That page doesn&apos;t exist.</FullPageMessage>;
  }
  if (!session.data.active) return <CodeForm />;
  return <Portal />;
}

function Portal() {
  const me = useSession();
  const leave = useLeaveAdmin();
  const navigate = useNavigate();
  const liveEmail = useLiveEmail().data;
  // Only a staging server has this page.
  const nav = liveEmail?.available
    ? [...NAV, { to: '/admin/live-email', label: 'Real email', end: false }]
    : NAV;

  return (
    <div className="min-h-screen bg-ink-50 lg:pl-56">
      <aside className="border-b border-ink-800 bg-ink-900 text-ink-100 lg:fixed lg:inset-y-0 lg:left-0 lg:w-56 lg:border-r lg:border-b-0">
        <div className="flex h-full flex-col gap-4 px-3 py-4">
          <div className="px-2">
            <p className="text-sm font-semibold text-white">Mailora</p>
            <p className="text-xs text-ink-500">Platform administration</p>
          </div>
          <nav aria-label="Administration" className="flex flex-wrap gap-0.5 lg:flex-col">
            {nav.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  cn(
                    'rounded-md px-2.5 py-1.5 text-sm font-medium',
                    isActive
                      ? 'bg-ink-700 text-white'
                      : 'text-ink-300 hover:bg-ink-800 hover:text-white',
                  )
                }
              >
                {item.label}
              </NavLink>
            ))}
          </nav>
          <div className="flex items-center justify-between gap-2 border-t border-ink-700 pt-3 lg:mt-auto lg:block">
            <p className="truncate px-2 text-xs text-ink-500">{me.user.email}</p>
            <button
              type="button"
              disabled={leave.isPending}
              className="shrink-0 rounded-md px-2 py-1.5 text-left text-sm font-medium text-ink-200 hover:bg-ink-800 hover:text-white disabled:opacity-60 lg:mt-2 lg:w-full"
              onClick={() => leave.mutate(undefined, { onSettled: () => navigate('/app') })}
            >
              {leave.isPending ? 'Leaving…' : 'Leave admin'}
            </button>
          </div>
        </div>
      </aside>
      <main id="main" className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
        <Alert tone="warning" className="mb-6">
          You are in the platform admin portal. Everything you open or change here is recorded in
          the audit log.
        </Alert>
        {liveEmail?.active && liveEmail.window && <LiveEmailBanner window={liveEmail.window} />}
        <Outlet />
      </main>
    </div>
  );
}

export default AdminLayout;

/** Shown inside a page when an admin request fails for another reason. */
export function AdminError({ error }: { error: Error }) {
  return <Alert tone="danger">{error.message}</Alert>;
}
