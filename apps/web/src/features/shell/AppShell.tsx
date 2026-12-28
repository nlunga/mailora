import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { ROLE_LABELS } from '@mailora/shared';
import { Button } from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import { Logo } from '../../components/ui/Logo';
import { buttonClass } from '../../components/ui/button-styles';
import { cn } from '../../lib/cn';
import { useCan, useLogout, useSession, useSwitchOrganisation } from '../auth/session';
import { useBilling } from '../billing/api';
import { useAdminSession, usePlatformStatus } from '../admin/api';
import { HELP_URL, NAV_GROUPS } from './nav';
import { QuickSearch } from './QuickSearch';
import { VerificationBanner } from './VerificationBanner';

function OrganisationSwitcher({ onNavigate }: { onNavigate?: () => void }) {
  const id = useId();
  const me = useSession();
  const switchOrganisation = useSwitchOrganisation();
  const navigate = useNavigate();
  const active = me.activeOrganisation;

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="sr-only">
        Organisation
      </label>
      <select
        id={id}
        value={active?.id ?? ''}
        disabled={switchOrganisation.isPending}
        onChange={(e) => {
          if (e.target.value === '__new') {
            onNavigate?.();
            navigate('/app/organisations/new');
            return;
          }
          switchOrganisation.mutate(e.target.value, {
            onSuccess: () => {
              onNavigate?.();
              navigate('/app');
            },
          });
        }}
        className="h-9 w-full truncate rounded-md border border-ink-200 bg-white px-2.5 text-sm font-medium text-ink-900 shadow-xs hover:border-ink-300 focus:border-brand-500 focus:ring-4 focus:ring-brand-100 focus:outline-none"
      >
        {!active && <option value="">Choose an organisation</option>}
        {me.organisations.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
        <option value="__new">+ New organisation…</option>
      </select>
      {switchOrganisation.isError && (
        <p role="alert" className="px-1 text-xs text-danger-700">
          {switchOrganisation.error.message}
        </p>
      )}
    </div>
  );
}

/** How much of the month's sending is used, for people who can see billing. */
function SendingMeter({ onNavigate }: { onNavigate?: () => void }) {
  const billing = useBilling(useCan('billing:read'));
  const meter = billing.data?.meters.find((m) => m.key === 'monthlyEmails');
  if (!meter || meter.limit === null || meter.limit <= 0) return null;
  const share = Math.min(1, meter.used / meter.limit);
  return (
    <Link
      to="/app/settings/billing"
      onClick={onNavigate}
      aria-label={`Emails this month: ${meter.used.toLocaleString()} of ${meter.limit.toLocaleString()}. See usage`}
      className="block rounded-md border border-ink-200 bg-white px-3 py-2.5 transition-colors hover:border-ink-300"
    >
      <span className="flex items-baseline justify-between gap-2 text-xs text-ink-600">
        <span>Emails this month</span>
        <span className="tabular-nums">
          <span className="font-semibold text-ink-900">{meter.used.toLocaleString()}</span> /{' '}
          {meter.limit.toLocaleString()}
        </span>
      </span>
      <span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-ink-100">
        <span
          className={cn(
            'block h-full rounded-full',
            share >= 1 ? 'bg-danger-600' : share >= 0.8 ? 'bg-warning-600' : 'bg-brand-500',
          )}
          style={{ width: `${share * 100}%` }}
        />
      </span>
    </Link>
  );
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => [...part][0])
    .filter((_, i, all) => i === 0 || i === all.length - 1)
    .join('')
    .toUpperCase();

const footerButton =
  'flex size-8 shrink-0 items-center justify-center rounded-md text-ink-600 transition-colors hover:bg-ink-200 hover:text-ink-900 disabled:opacity-50';

function Sidebar({ onNavigate, onSearch }: { onNavigate?: () => void; onSearch: () => void }) {
  const me = useSession();
  const logout = useLogout();
  const permissions = me.activeOrganisation?.permissions ?? [];

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-col gap-3 px-3 pt-4 pb-2">
        <Link to="/app" className="w-fit px-1.5" onClick={onNavigate}>
          <Logo />
        </Link>
        <OrganisationSwitcher onNavigate={onNavigate} />
        <button
          type="button"
          onClick={onSearch}
          className="flex h-9 items-center gap-2.5 rounded-md px-2.5 text-sm text-ink-600 transition-colors hover:bg-ink-200/60 hover:text-ink-900"
        >
          <Icon name="search" />
          Search
          <kbd className="ml-auto rounded-sm border border-ink-300 px-1.5 font-sans text-xs text-ink-600">
            {/Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘K' : 'Ctrl K'}
          </kbd>
        </button>
      </div>
      <nav
        aria-label="Main"
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-3 pt-1 pb-4"
      >
        {NAV_GROUPS.map((group) => {
          const items = group.items.filter(
            (i) => !i.permission || permissions.includes(i.permission),
          );
          return (
            <div key={group.title ?? 'top'} className="flex flex-col gap-px">
              {group.title && (
                <p className="px-2.5 pb-1 text-xs font-medium text-ink-500">{group.title}</p>
              )}
              {items.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  onClick={onNavigate}
                  className={({ isActive }) =>
                    cn(
                      'group flex shrink-0 items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm font-medium transition-colors max-lg:py-2.5',
                      isActive
                        ? 'bg-white text-ink-900 shadow-sm'
                        : 'text-ink-600 hover:bg-ink-200/60 hover:text-ink-900',
                    )
                  }
                >
                  <Icon name={item.icon} className="group-aria-[current=page]:text-brand-600" />
                  {item.label}
                </NavLink>
              ))}
            </div>
          );
        })}
      </nav>
      <div className="flex flex-col gap-2.5 border-t border-ink-200 px-3 py-3">
        <div>
          <a
            href={HELP_URL}
            target="_blank"
            rel="noopener"
            onClick={onNavigate}
            className="flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm font-medium text-ink-600 transition-colors hover:bg-ink-200/60 hover:text-ink-900 max-lg:py-2.5"
          >
            <Icon name="help" />
            Help and guides
            <span className="sr-only">(opens in a new tab)</span>
          </a>
          <AdminLink onNavigate={onNavigate} />
        </div>
        <SendingMeter onNavigate={onNavigate} />
        <div className="flex items-center gap-1">
          <NavLink
            to="/app/settings/account"
            onClick={onNavigate}
            aria-label="Your account"
            title={me.user.email}
            className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md p-1 transition-colors hover:bg-ink-200/60 aria-[current=page]:bg-white aria-[current=page]:shadow-sm"
          >
            <span
              aria-hidden="true"
              className="flex size-8 shrink-0 items-center justify-center rounded-full bg-ink-900 text-xs font-semibold text-white"
            >
              {initials(me.user.name)}
            </span>
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium text-ink-900">
                {me.user.name}
              </span>
              {me.activeOrganisation && (
                <span className="block truncate text-xs text-ink-600">
                  {ROLE_LABELS[me.activeOrganisation.role]}
                </span>
              )}
            </span>
          </NavLink>
          <button
            type="button"
            aria-label="Sign out"
            title="Sign out"
            disabled={logout.isPending}
            onClick={() => logout.mutate()}
            className={footerButton}
          >
            <Icon name="logout" />
          </button>
        </div>
      </div>
    </div>
  );
}

/** For platform administrators only (the API decides; ADR-0017). */
function AdminLink({ onNavigate }: { onNavigate?: () => void }) {
  const session = useAdminSession();
  if (!session.data?.isAdmin) return null;
  return (
    <Link
      to="/admin"
      onClick={onNavigate}
      className="block rounded-md px-2.5 py-1.5 text-sm font-medium text-ink-600 hover:bg-ink-200/60 hover:text-ink-900"
    >
      Platform admin
    </Link>
  );
}

/** Maintenance and the administrators' announcement, above every page (ADR-0017). */
function PlatformBanner() {
  const status = usePlatformStatus();
  const data = status.data;
  if (!data) return null;
  const maintenance = data.maintenance.enabled;
  const announcement = data.announcement;
  if (!maintenance && !announcement) return null;
  return (
    <>
      {maintenance && (
        <div
          role="status"
          className="border-b border-warning-600/20 bg-warning-50 px-4 py-2 text-sm text-warning-700 print:hidden"
        >
          <div className="mx-auto max-w-6xl">
            {data.maintenance.message ||
              'Mailora is undergoing maintenance. You can look around, but changes are paused for a few minutes.'}
          </div>
        </div>
      )}
      {announcement && (
        <div
          role="status"
          className={cn(
            'border-b px-4 py-2 text-sm print:hidden',
            announcement.tone === 'warning'
              ? 'border-warning-600/20 bg-warning-50 text-warning-700'
              : 'border-brand-200 bg-brand-50 text-brand-800',
          )}
        >
          <div className="mx-auto max-w-6xl">{announcement.message}</div>
        </div>
      )}
    </>
  );
}

/**
 * A plan problem worth knowing about anywhere in the app (ADR-0016): a failed
 * payment or a limit reached. Only for people who can see billing.
 */
function BillingBanner() {
  const canRead = useCan('billing:read');
  const billing = useBilling(canRead);
  const { pathname } = useLocation();
  if (!billing.data || pathname.startsWith('/app/settings/billing')) return null;
  const pastDue = billing.data.status === 'past_due';
  const full = billing.data.meters.some(
    (m) =>
      (m.key === 'contacts' || m.key === 'monthlyEmails') && m.limit !== null && m.used >= m.limit,
  );
  if (!pastDue && !full) return null;
  return (
    <div className="border-b border-warning-600/20 bg-warning-50 px-4 py-2 text-sm text-warning-700 print:hidden">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-3 gap-y-1">
        <span>
          {pastDue
            ? 'The last payment for your plan failed. Update your card to keep it.'
            : 'Your organisation has reached a plan limit: new contacts or sending are paused.'}
        </span>
        <Link to="/app/settings/billing" className="font-medium underline">
          Go to billing
        </Link>
      </div>
    </div>
  );
}

/** Pages still open to someone the organisation asks for two-factor sign-in. */
const OPEN_WITHOUT_MFA = ['/app/settings/account', '/app/organisations/new'];

/**
 * The organisation requires two-factor sign-in and the user has not turned it
 * on (AUD-400): every page but account settings explains, and the API refuses
 * the organisation's data until then.
 */
function MfaGate({ children }: { children: ReactNode }) {
  const me = useSession();
  const { pathname } = useLocation();
  const blocked =
    me.activeOrganisation?.requireMfa === true &&
    !me.user.mfaEnabled &&
    !OPEN_WITHOUT_MFA.some((p) => pathname.startsWith(p));
  if (!blocked) return <>{children}</>;
  return (
    <section
      aria-labelledby="mfa-required-title"
      className="mx-auto flex max-w-lg flex-col gap-3 rounded-lg border border-ink-200 bg-white p-6"
    >
      <h1 id="mfa-required-title" className="text-lg font-semibold text-ink-900">
        Turn on two-factor sign-in
      </h1>
      <p className="text-sm text-ink-700">
        {me.activeOrganisation!.name} asks everyone to use two-factor sign-in. Turn it on for your
        account to continue.
      </p>
      <div>
        <Link to="/app/settings/account" className={buttonClass()}>
          Go to your account settings
        </Link>
      </div>
    </section>
  );
}

export function AppShell() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const drawerRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'k')
        return;
      // One dialog at a time: leave an open one alone.
      if (document.querySelector('dialog[open]')) return;
      e.preventDefault();
      setMobileOpen(false);
      setSearching(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const openSearch = () => {
    setMobileOpen(false);
    setSearching(true);
  };

  useEffect(() => {
    if (!mobileOpen) return;
    // Move focus into the drawer, close on Escape, restore focus on close.
    drawerRef.current?.focus();
    const toggle = toggleRef.current;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMobileOpen(false);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      toggle?.focus();
    };
  }, [mobileOpen]);

  return (
    <div className="min-h-screen lg:py-2 lg:pr-2 lg:pl-60 print:p-0">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-white focus:px-3 focus:py-2 focus:shadow-md"
      >
        Skip to content
      </a>

      <aside className="fixed inset-y-0 left-0 hidden w-60 lg:block print:hidden">
        <Sidebar onSearch={openSearch} />
      </aside>

      <header className="sticky top-0 z-30 flex h-14 print:hidden items-center gap-3 border-b border-ink-200 bg-ink-100/95 px-3 backdrop-blur lg:hidden">
        <Button
          ref={toggleRef}
          variant="ghost"
          size="sm"
          aria-label="Open navigation"
          aria-expanded={mobileOpen}
          aria-controls="mobile-nav"
          onClick={() => setMobileOpen(true)}
        >
          <Icon name="menu" className="size-5" />
        </Button>
        <Logo />
        <Button
          variant="ghost"
          size="sm"
          aria-label="Search pages"
          className="ml-auto"
          onClick={openSearch}
        >
          <Icon name="search" className="size-5" />
        </Button>
      </header>

      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation"
        >
          <div
            className="absolute inset-0 bg-ink-900/40"
            onClick={() => setMobileOpen(false)}
            aria-hidden="true"
          />
          <div
            id="mobile-nav"
            ref={drawerRef}
            tabIndex={-1}
            className="absolute inset-y-0 left-0 w-72 max-w-[85vw] bg-ink-100 shadow-lg focus:outline-none"
          >
            <Button
              variant="ghost"
              size="sm"
              aria-label="Close navigation"
              className="absolute top-4 right-3"
              onClick={() => setMobileOpen(false)}
            >
              <Icon name="close" className="size-5" />
            </Button>
            <Sidebar onNavigate={() => setMobileOpen(false)} onSearch={openSearch} />
          </div>
        </div>
      )}

      {searching && <QuickSearch onClose={() => setSearching(false)} />}

      {/* The work area: one sheet resting on the canvas, beside the navigation. */}
      <div className="min-h-[calc(100vh-3.5rem)] bg-ink-50 lg:min-h-[calc(100vh-1rem)] lg:overflow-clip lg:rounded-xl lg:border lg:border-ink-200 lg:shadow-xs print:border-0 print:bg-white print:shadow-none">
        <PlatformBanner />
        <VerificationBanner />
        <BillingBanner />
        <main id="main" tabIndex={-1} className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
          <MfaGate>
            <Outlet />
          </MfaGate>
        </main>
      </div>
    </div>
  );
}
