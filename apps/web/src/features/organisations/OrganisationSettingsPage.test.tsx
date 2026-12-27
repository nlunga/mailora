import { fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OrganisationRole } from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../test-utils';
import { meAs } from '../contacts/fixtures.test-helpers';
import OrganisationSettingsPage from './OrganisationSettingsPage';

afterEach(() => vi.unstubAllGlobals());

const ORG_ID = '44444444-4444-4444-8444-444444444444';
/** A session whose organisation has a real id, as the rename sends it. */
function meWithOrg(role: OrganisationRole) {
  const me = meAs(role);
  return {
    ...me,
    organisations: me.organisations.map((o) => ({ ...o, id: ORG_ID })),
    activeOrganisation: { ...me.activeOrganisation!, id: ORG_ID },
  };
}

function open(role: OrganisationRole) {
  const sent: unknown[] = [];
  routeFetch({
    'PATCH /api/organisation': (body) => {
      sent.push(body);
      const me = meWithOrg(role);
      const name = (body as { name: string }).name;
      return {
        status: 200,
        body: { ...me, activeOrganisation: { ...me.activeOrganisation!, name } },
      };
    },
  });
  renderRoutes(
    [{ path: '/app/settings/organisation', element: <OrganisationSettingsPage /> }],
    '/app/settings/organisation',
    (c) => c.setQueryData(['me'], meWithOrg(role)),
  );
  return { sent };
}

describe('OrganisationSettingsPage', () => {
  it('renames the organisation for an owner', async () => {
    const { sent } = open('owner');
    fireEvent.change(screen.getByLabelText('Organisation name'), {
      target: { value: 'Acme Holdings' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Rename organisation' }));
    expect(await screen.findByText('The organisation is renamed.')).toBeInTheDocument();
    expect(screen.getByText('Settings for Acme Holdings.')).toBeInTheDocument();
    expect(sent).toEqual([{ organisationId: ORG_ID, name: 'Acme Holdings' }]);
  });

  it('refuses a name that is too short without sending it', async () => {
    const { sent } = open('admin');
    fireEvent.change(screen.getByLabelText('Organisation name'), { target: { value: 'A' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename organisation' }));
    expect(await screen.findByText('Use at least 2 characters')).toBeInTheDocument();
    expect(sent).toEqual([]);
  });

  it('shows the name, without a form, to roles that cannot rename', () => {
    open('marketing_manager');
    expect(screen.queryByLabelText('Organisation name')).not.toBeInTheDocument();
    expect(screen.getByText(/Only owners and administrators can rename it/)).toBeInTheDocument();
  });
});
