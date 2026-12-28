import type { Permission } from '@mailora/shared';
import type { IconName } from '../../components/ui/Icon';

export interface NavItem {
  to: string;
  label: string;
  icon: IconName;
  end?: boolean;
  /** Shown only to people with this permission. */
  permission?: Permission;
}

export interface NavGroup {
  /** Null for the first group, which needs no heading. */
  title: string | null;
  items: NavItem[];
}

/** The app's pages, grouped by the job they belong to: who, what is sent, how it looks, set-up. */
export const NAV_GROUPS: NavGroup[] = [
  { title: null, items: [{ to: '/app', label: 'Overview', end: true, icon: 'home' }] },
  {
    title: 'Send',
    items: [
      { to: '/app/campaigns', label: 'Campaigns', icon: 'send' },
      { to: '/app/automations', label: 'Automations', icon: 'flow' },
      { to: '/app/analytics', label: 'Reports', icon: 'chart' },
      { to: '/app/deliverability', label: 'Deliverability', icon: 'shield' },
    ],
  },
  {
    title: 'People',
    items: [
      { to: '/app/contacts', label: 'Contacts', icon: 'contact' },
      { to: '/app/audiences', label: 'Audiences', icon: 'list' },
      { to: '/app/segments', label: 'Segments', icon: 'filter' },
      { to: '/app/forms', label: 'Forms', icon: 'form' },
    ],
  },
  {
    title: 'Create',
    items: [
      { to: '/app/designs', label: 'Email designs', icon: 'mail' },
      { to: '/app/templates', label: 'Templates', icon: 'grid' },
      { to: '/app/images', label: 'Images', icon: 'image' },
      { to: '/app/brand', label: 'Brand kits', icon: 'palette' },
    ],
  },
  {
    title: 'Workspace',
    items: [
      { to: '/app/settings/organisation', label: 'Organisation', icon: 'building' },
      { to: '/app/settings/team', label: 'Team', icon: 'people' },
      { to: '/app/settings/integrations', label: 'Integrations', icon: 'plug' },
      { to: '/app/exports', label: 'Exports', icon: 'download' },
      { to: '/app/settings/audit', label: 'Audit log', icon: 'file', permission: 'audit:read' },
      { to: '/app/settings/billing', label: 'Billing', icon: 'card', permission: 'billing:read' },
    ],
  },
];

/** The help site (docs/, help edition), served beside the app; not one of its routes. */
export const HELP_URL = '/docs/';

export interface Destination extends NavItem {
  group: string;
  /** Opens in a new tab: a page outside the app. */
  external?: boolean;
  /** Other words people look for it by. */
  keywords?: string;
}

/** Pages reached from a button elsewhere, offered in quick search too. */
const SHORTCUTS: Destination[] = [
  {
    to: '/app/contacts/new',
    label: 'Add a contact',
    icon: 'user-plus',
    group: 'Shortcuts',
    permission: 'contacts:write',
    keywords: 'new create subscriber',
  },
  {
    to: '/app/contacts/imports',
    label: 'Import contacts',
    icon: 'download',
    group: 'Shortcuts',
    permission: 'contacts:write',
    keywords: 'csv upload',
  },
  {
    to: '/app/segments/new',
    label: 'New segment',
    icon: 'filter',
    group: 'Shortcuts',
    permission: 'contacts:write',
    keywords: 'create filter',
  },
  {
    to: '/app/contacts/settings',
    label: 'Custom fields and tags',
    icon: 'tag',
    group: 'Shortcuts',
    keywords: 'attributes',
  },
  {
    to: '/app/settings/account',
    label: 'Account settings',
    icon: 'user',
    group: 'Shortcuts',
    keywords: 'password two-factor profile name email',
  },
  {
    to: HELP_URL,
    label: 'Help and guides',
    icon: 'help',
    group: 'Help',
    external: true,
    keywords: 'documentation docs user manual support how to',
  },
  {
    to: `${HELP_URL}tutorials/`,
    label: 'Tutorials',
    icon: 'help',
    group: 'Help',
    external: true,
    keywords: 'help documentation docs learn guide walkthrough',
  },
  {
    to: `${HELP_URL}tutorials/faq`,
    label: 'Questions and answers',
    icon: 'help',
    group: 'Help',
    external: true,
    keywords: 'help documentation docs faq problem troubleshooting',
  },
];

const KEYWORDS: Record<string, string> = {
  '/app': 'dashboard home',
  '/app/analytics': 'analytics statistics performance',
  '/app/deliverability': 'domains dkim spf dmarc bounces',
  '/app/designs': 'builder editor',
  '/app/images': 'media library files',
  '/app/brand': 'logo colours fonts',
  '/app/settings/integrations': 'api keys webhooks',
  '/app/settings/billing': 'plan invoices payment usage',
  '/app/settings/team': 'members users invite roles',
};

/** Destinations whose name or keywords hold every word typed, best matches first. */
export function findDestinations(query: string, permissions: readonly string[]): Destination[] {
  const all: Destination[] = [
    ...NAV_GROUPS.flatMap((g) =>
      g.items.map((i) => ({ ...i, group: g.title ?? 'Pages', keywords: KEYWORDS[i.to] })),
    ),
    ...SHORTCUTS,
  ].filter((d) => !d.permission || permissions.includes(d.permission));
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return all;
  const rank = (d: Destination) => (d.label.toLowerCase().startsWith(words[0]!) ? 0 : 1);
  return all
    .filter((d) => {
      const text = `${d.label} ${d.keywords ?? ''}`.toLowerCase();
      return words.every((word) => text.includes(word));
    })
    .sort((a, b) => rank(a) - rank(b));
}
