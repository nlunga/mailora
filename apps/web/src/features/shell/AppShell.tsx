import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { ROLE_LABELS, type Permission } from '@mailora/shared';
import { Button } from '../../components/ui/Button';
import { Logo } from '../../components/ui/Logo';
import { cn } from '../../lib/cn';
import { useCan, useLogout, useSession, useSwitchOrganisation } from '../auth/session';
import { useBilling } from '../billing/api';
import { useAdminSession, usePlatformStatus } from '../admin/api';
import { VerificationBanner } from './VerificationBanner';

interface NavItem {
  to: string;
  label: string;
  icon: ReactNode;
  end?: boolean;
  /** Shown only to people with this permission. */
  permission?: Permission;
}

const iconClass = 'size-4.5 shrink-0';
const NAV: NavItem[] = [
  {
    to: '/app',
    label: 'Overview',
    end: true,
    icon: (
      <svg className={iconClass} viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path
          d="M3 10.5 10 4l7 6.5M5 9v7h10V9"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
      </svg>
    ),
  },
  {
    to: '/app/contacts',
    label: 'Contacts',
    icon: (
      <svg className={iconClass} viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <rect x="3" y="3.5" width="14" height="13" rx="2" stroke="currentColor" strokeWidth="1.6" />
        <circle cx="10" cy="8.5" r="2.2" stroke="currentColor" strokeWidth="1.6" />
        <path
          d="M6.5 14c.6-1.5 1.9-2.3 3.5-2.3s2.9.8 3.5 2.3"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
    ),
  },
  {
    to: '/app/audiences',
    label: 'Audiences',
    icon: (
      <svg className={iconClass} viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path
          d="M4 5h12M4 10h12M4 15h7"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
    ),
  },
  {
    to: '/app/segments',
    label: 'Segments',
    icon: (
      <svg className={iconClass} viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path
          d="M3.5 4.5h13l-5 6v4.5l-3 1.5v-6l-5-6Z"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
      </svg>
    ),
  },
  {
    to: '/app/campaigns',
    label: 'Campaigns',
    icon: (
      <svg className={iconClass} viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path
          d="M3 9.5 16.5 3.5 13 16.5l-3.5-5-6.5-2Z"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <path d="m9.5 11.5 7-8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    ),
  },
  {
    to: '/app/automations',
    label: 'Automations',
    icon: (
      <svg className={iconClass} viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <rect x="3" y="2.5" width="6" height="4" rx="1" stroke="currentColor" strokeWidth="1.6" />
        <rect x="11" y="13.5" width="6" height="4" rx="1" stroke="currentColor" strokeWidth="1.6" />
        <path
          d="M6 6.5v3.5a2 2 0 0 0 2 2h4a2 2 0 0 1 2 2"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
    ),
  },
  {
    to: '/app/forms',
    label: 'Forms',
    icon: (
      <svg className={iconClass} viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <rect
          x="3.5"
          y="2.5"
          width="13"
          height="15"
          rx="1.5"
          stroke="currentColor"
          strokeWidth="1.6"
        />
        <path
          d="M6.5 7h7M6.5 10.5h7"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
        <rect x="6.5" y="13" width="4" height="2" rx="0.5" fill="currentColor" />
      </svg>
    ),
  },
  {
    to: '/app/analytics',
    label: 'Reports',
    icon: (
      <svg className={iconClass} viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path
          d="M3.5 16.5h13M6 13.5V9M10 13.5V5M14 13.5v-6"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
    ),
  },
  {
    to: '/app/deliverability',
    label: 'Deliverability',
    icon: (
      <svg className={iconClass} viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path
          d="M10 2.5 3.5 5v4.5c0 4 2.8 7 6.5 8 3.7-1 6.5-4 6.5-8V5L10 2.5Z"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <path
          d="m7 10 2 2 4-4"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    ),
  },
  {
    to: '/app/designs',
    label: 'Email designs',
    icon: (
      <svg className={iconClass} viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <rect x="3" y="4" width="14" height="12" rx="2" stroke="currentColor" strokeWidth="1.6" />
        <path
          d="M3.5 5 10 10l6.5-5M6 13h4"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    ),
  },
  {
    to: '/app/templates',
    label: 'Templates',
    icon: (
      <svg className={iconClass} viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <rect x="3" y="3" width="6" height="6" rx="1.5" stroke="currentColor" strokeWidth="1.6" />
        <rect x="11" y="3" width="6" height="6" rx="1.5" stroke="currentColor" strokeWidth="1.6" />
        <rect x="3" y="11" width="6" height="6" rx="1.5" stroke="currentColor" strokeWidth="1.6" />
        <rect x="11" y="11" width="6" height="6" rx="1.5" stroke="currentColor" strokeWidth="1.6" />
      </svg>
    ),
  },
  {
    to: '/app/images',
    label: 'Images',
    icon: (
      <svg className={iconClass} viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <rect x="3" y="4" width="14" height="12" rx="2" stroke="currentColor" strokeWidth="1.6" />
        <circle cx="7.5" cy="8.5" r="1.5" stroke="currentColor" strokeWidth="1.4" />
        <path
          d="m3.5 14.5 4-4 3 3 2-2 4 4"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
      </svg>
    ),
  },
  {
    to: '/app/brand',
    label: 'Brand kits',
    icon: (
      <svg className={iconClass} viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path
          d="M10 3a7 7 0 1 0 0 14c1 0 1.5-.7 1.5-1.4 0-1.2-1-1.6-1-2.6 0-.8.7-1.5 1.5-1.5h1.5A3.5 3.5 0 0 0 17 8c0-2.8-3.1-5-7-5Z"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <circle cx="6.5" cy="9" r="1" fill="currentColor" />
        <circle cx="9" cy="6" r="1" fill="currentColor" />
        <circle cx="12.5" cy="6.5" r="1" fill="currentColor" />
      </svg>
    ),
  },
  {
    to: '/app/exports',
    label: 'Exports',
    icon: (
      <svg className={iconClass} viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path
          d="M10 3v9M6.5 8.5 10 12l3.5-3.5M4 14.5v1.5a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-1.5"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    ),
  },
  {
    to: '/app/settings/integrations',
    label: 'Integrations',
    icon: (
      <svg className={iconClass} viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path
          d="M8 6V3M12 6V3M6 6h8v3a4 4 0 0 1-8 0V6ZM10 13v4"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    ),
  },
  {
    to: '/app/settings/organisation',
    label: 'Organisation',
    icon: (
      <svg className={iconClass} viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path
          d="M3.5 17V4.5a1 1 0 0 1 1-1h7a1 1 0 0 1 1 1V17M12.5 8h3a1 1 0 0 1 1 1v8M2 17h16M6.5 6.5h3M6.5 9.5h3M6.5 12.5h3"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
    ),
  },
  {
    to: '/app/settings/team',
    label: 'Team',
    icon: (
      <svg className={iconClass} viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <circle cx="8" cy="7" r="3" stroke="currentColor" strokeWidth="1.6" />
        <path
          d="M2.5 16c.8-2.6 3-4 5.5-4s4.7 1.4 5.5 4M13 4.3a3 3 0 0 1 0 5.4M15.5 12.5c1 .7 1.6 1.9 2 3.5"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
    ),
  },
  {
    to: '/app/settings/audit',
    label: 'Audit log',
    permission: 'audit:read',
    icon: (
      <svg className={iconClass} viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path
          d="M5.5 2.5h6l3 3v12h-9v-15ZM11.5 2.5v3h3M8 9.5h4M8 12.5h4M8 15h2.5"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    ),
  },
  {
    to: '/app/settings/billing',
    label: 'Billing',
    permission: 'billing:read',
    icon: (
      <svg className={iconClass} viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <rect
          x="2.5"
          y="4.5"
          width="15"
          height="11"
          rx="2"
          stroke="currentColor"
          strokeWidth="1.6"
        />
        <path d="M2.5 8h15M6 12h3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    ),
  },
];

function OrganisationSwitcher({ onNavigate }: { onNavigate?: () => void }) {
  const id = useId();
  const me = useSession();
  const switchOrganisation = useSwitchOrganisation();
  const navigate = useNavigate();
  const active = me.activeOrganisation;

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="px-1 text-xs font-medium tracking-wide text-ink-500 uppercase">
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

function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const me = useSession();
  const logout = useLogout();
  const permissions = me.activeOrganisation?.permissions ?? [];

  return (
    <div className="flex h-full flex-col gap-6 px-4 py-5">
      <Link to="/app" className="px-1" onClick={onNavigate}>
        <Logo />
      </Link>
      <OrganisationSwitcher onNavigate={onNavigate} />
      <nav aria-label="Main" className="flex flex-col gap-0.5">
        {NAV.filter((item) => !item.permission || permissions.includes(item.permission)).map(
          (item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              onClick={onNavigate}
              className={({ isActive }) =>
                cn(
                  'flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm font-medium transition-colors',
                  isActive
                    ? 'bg-brand-50 text-brand-700'
                    : 'text-ink-600 hover:bg-ink-100 hover:text-ink-900',
                )
              }
            >
              {item.icon}
              {item.label}
            </NavLink>
          ),
        )}
      </nav>
      <div className="mt-auto border-t border-ink-200 pt-4">
        <AdminLink onNavigate={onNavigate} />
        <div className="px-1">
          <p className="truncate text-sm font-medium text-ink-900">{me.user.name}</p>
          <p className="truncate text-xs text-ink-500">{me.user.email}</p>
          {me.activeOrganisation && (
            <p className="mt-0.5 text-xs text-ink-500">{ROLE_LABELS[me.activeOrganisation.role]}</p>
          )}
          <NavLink
            to="/app/settings/account"
            onClick={onNavigate}
            className="mt-2 inline-block text-sm font-medium text-brand-700 hover:underline"
          >
            Your account
          </NavLink>
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="mt-3 w-full justify-start"
          loading={logout.isPending}
          onClick={() => logout.mutate()}
        >
          Sign out
        </Button>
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
      className="mb-3 block rounded-md px-2.5 py-2 text-sm font-medium text-ink-600 hover:bg-ink-100 hover:text-ink-900"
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
        <Link
          to="/app/settings/account"
          className="inline-flex items-center rounded-md bg-brand-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-brand-700"
        >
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
    <div className="min-h-screen lg:pl-64 print:pl-0">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-white focus:px-3 focus:py-2 focus:shadow-md"
      >
        Skip to content
      </a>

      <aside className="fixed inset-y-0 left-0 hidden w-64 print:hidden overflow-y-auto border-r border-ink-200 bg-white lg:block">
        <Sidebar />
      </aside>

      <header className="sticky top-0 z-30 flex h-14 print:hidden items-center gap-3 border-b border-ink-200 bg-white/95 px-4 backdrop-blur lg:hidden">
        <Button
          ref={toggleRef}
          variant="ghost"
          size="sm"
          aria-label="Open navigation"
          aria-expanded={mobileOpen}
          aria-controls="mobile-nav"
          onClick={() => setMobileOpen(true)}
        >
          <svg className="size-5" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <path
              d="M3 5h14M3 10h14M3 15h14"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
            />
          </svg>
        </Button>
        <Logo />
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
            className="absolute inset-y-0 left-0 w-72 max-w-[85vw] overflow-y-auto bg-white shadow-lg focus:outline-none"
          >
            <Button
              variant="ghost"
              size="sm"
              aria-label="Close navigation"
              className="absolute top-4 right-3"
              onClick={() => setMobileOpen(false)}
            >
              <svg className="size-5" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <path
                  d="m5 5 10 10M15 5 5 15"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                />
              </svg>
            </Button>
            <Sidebar onNavigate={() => setMobileOpen(false)} />
          </div>
        </div>
      )}

      <PlatformBanner />
      <VerificationBanner />
      <BillingBanner />
      <main id="main" tabIndex={-1} className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
        <MfaGate>
          <Outlet />
        </MfaGate>
      </main>
    </div>
  );
}
