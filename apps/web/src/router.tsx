import { lazy, Suspense, type ComponentType } from 'react';
import { createBrowserRouter } from 'react-router';
import { FullPageLoading, FullPageMessage } from './components/ui/FullPageState';
import { PublicOnly, RequireAuth } from './features/auth/guards';
import { AppShell } from './features/shell/AppShell';

/** Route-level code splitting: each page loads only when first visited. */
function page(load: () => Promise<{ default: ComponentType }>) {
  const Component = lazy(load);
  return (
    <Suspense fallback={<FullPageLoading />}>
      <Component />
    </Suspense>
  );
}

function RouteError() {
  return (
    <FullPageMessage title="Something went wrong">
      <p>
        Try reloading the page. If the problem continues, contact support.{' '}
        <a href="/app" className="font-medium text-brand-700 hover:underline">
          Back to Mailora
        </a>
      </p>
    </FullPageMessage>
  );
}

export const router = createBrowserRouter([
  {
    path: '/',
    element: page(() => import('./features/home/HomePage')),
    errorElement: <RouteError />,
  },
  {
    element: <PublicOnly />,
    errorElement: <RouteError />,
    children: [
      { path: '/login', element: page(() => import('./features/auth/LoginPage')) },
      { path: '/register', element: page(() => import('./features/auth/RegisterPage')) },
      {
        path: '/forgot-password',
        element: page(() => import('./features/auth/ForgotPasswordPage')),
      },
    ],
  },
  // Emailed links: these work whether or not someone is signed in.
  {
    errorElement: <RouteError />,
    children: [
      { path: '/verify-email', element: page(() => import('./features/auth/VerifyEmailPage')) },
      {
        path: '/confirm-email',
        element: page(() => import('./features/account/ConfirmEmailPage')),
      },
      {
        path: '/undo-email-change',
        element: page(() => import('./features/account/UndoEmailChangePage')),
      },
      {
        path: '/reset-password',
        element: page(() => import('./features/auth/ResetPasswordPage')),
      },
      { path: '/invite', element: page(() => import('./features/invitations/InvitePage')) },
      {
        path: '/unsubscribe/test',
        element: page(() => import('./features/campaigns/TestUnsubscribePage')),
      },
      {
        path: '/unsubscribe/:token',
        element: page(() => import('./features/campaigns/UnsubscribePage')),
      },
    ],
  },
  {
    element: <RequireAuth />,
    errorElement: <RouteError />,
    children: [
      {
        // The builder is full screen, outside the app shell, and in its own chunk.
        path: '/app/designs/:id/edit',
        element: page(() => import('./features/designs/builder/BuilderPage')),
      },
      {
        // Platform administration (ADR-0017): its own layout and chunks.
        path: '/admin',
        element: page(() => import('./features/admin/AdminLayout')),
        children: [
          { index: true, element: page(() => import('./features/admin/OverviewPage')) },
          { path: 'monitoring', element: page(() => import('./features/admin/MonitoringPage')) },
          {
            path: 'organisations',
            element: page(() => import('./features/admin/OrganisationsPage')),
          },
          {
            path: 'organisations/:id',
            element: page(() => import('./features/admin/OrganisationPage')),
          },
          { path: 'users', element: page(() => import('./features/admin/UsersPage')) },
          { path: 'plans', element: page(() => import('./features/admin/PlansPage')) },
          { path: 'settings', element: page(() => import('./features/admin/SettingsPage')) },
          { path: 'live-email', element: page(() => import('./features/admin/LiveEmailPage')) },
          { path: 'audit', element: page(() => import('./features/admin/AuditPage')) },
        ],
      },
      {
        path: '/app',
        element: <AppShell />,
        children: [
          { index: true, element: page(() => import('./features/shell/OverviewPage')) },
          { path: 'contacts', element: page(() => import('./features/contacts/ContactsPage')) },
          {
            path: 'contacts/new',
            element: page(() => import('./features/contacts/NewContactPage')),
          },
          {
            path: 'contacts/settings',
            element: page(() => import('./features/contacts/ContactSettingsPage')),
          },
          {
            path: 'contacts/imports',
            element: page(() => import('./features/contacts/ImportsPage')),
          },
          {
            path: 'contacts/imports/:id',
            element: page(() => import('./features/contacts/ImportDetailPage')),
          },
          {
            path: 'contacts/:id',
            element: page(() => import('./features/contacts/ContactDetailPage')),
          },
          { path: 'audiences', element: page(() => import('./features/contacts/AudiencesPage')) },
          { path: 'segments', element: page(() => import('./features/segments/SegmentsPage')) },
          {
            path: 'segments/new',
            element: page(() => import('./features/segments/SegmentEditorPage')),
          },
          {
            path: 'segments/:id',
            element: page(() => import('./features/segments/SegmentEditorPage')),
          },
          { path: 'campaigns', element: page(() => import('./features/campaigns/CampaignsPage')) },
          {
            path: 'campaigns/:id',
            element: page(() => import('./features/campaigns/CampaignPage')),
          },
          {
            path: 'automations',
            element: page(() => import('./features/automations/AutomationsPage')),
          },
          {
            path: 'automations/:id',
            element: page(() => import('./features/automations/AutomationPage')),
          },
          { path: 'forms', element: page(() => import('./features/forms/FormsPage')) },
          { path: 'forms/:id', element: page(() => import('./features/forms/FormPage')) },
          {
            path: 'analytics',
            element: page(() => import('./features/analytics/AnalyticsPage')),
          },
          {
            path: 'deliverability',
            element: page(() => import('./features/deliverability/DeliverabilityPage')),
          },
          {
            path: 'deliverability/domains/:id',
            element: page(() => import('./features/deliverability/DomainPage')),
          },
          { path: 'designs', element: page(() => import('./features/designs/DesignsPage')) },
          { path: 'templates', element: page(() => import('./features/designs/TemplatesPage')) },
          { path: 'brand', element: page(() => import('./features/designs/BrandKitsPage')) },
          { path: 'images', element: page(() => import('./features/images/ImagesPage')) },
          {
            path: 'settings/account',
            element: page(() => import('./features/account/AccountPage')),
          },
          {
            path: 'settings/organisation',
            element: page(() => import('./features/organisations/OrganisationSettingsPage')),
          },
          {
            path: 'settings/team',
            element: page(() => import('./features/organisations/TeamPage')),
          },
          {
            path: 'exports',
            element: page(() => import('./features/exports/ExportsPage')),
          },
          {
            path: 'settings/audit',
            element: page(() => import('./features/audit/AuditLogPage')),
          },
          {
            path: 'settings/integrations',
            element: page(() => import('./features/integrations/IntegrationsPage')),
          },
          {
            path: 'settings/integrations/webhooks/:id',
            element: page(() => import('./features/integrations/WebhookPage')),
          },
          {
            path: 'settings/billing',
            element: page(() => import('./features/billing/BillingPage')),
          },
          {
            path: 'settings/billing/invoices/:id',
            element: page(() => import('./features/billing/InvoicePage')),
          },
          {
            path: 'settings/billing/fake-checkout',
            element: page(() => import('./features/billing/FakeCheckoutPage')),
          },
          {
            path: 'organisations/new',
            element: page(() => import('./features/organisations/NewOrganisationPage')),
          },
        ],
      },
    ],
  },
  {
    path: '*',
    element: <FullPageMessage title="Page not found">That page doesn't exist.</FullPageMessage>,
  },
]);
