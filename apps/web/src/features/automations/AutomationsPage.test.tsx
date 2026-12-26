import type { QueryClient } from '@tanstack/react-query';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OrganisationRole } from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../test-utils';
import { AUDIENCE_ID, audiencesBody, meAs, tagsBody } from '../contacts/fixtures.test-helpers';
import AutomationsPage from './AutomationsPage';
import { AUTOMATION_ID, summary } from './fixtures.test-helpers';

afterEach(() => vi.unstubAllGlobals());

const lookups = {
  'GET /api/audiences': () => ({ status: 200, body: audiencesBody }),
  'GET /api/tags': () => ({ status: 200, body: tagsBody }),
  'GET /api/custom-fields': () => ({ status: 200, body: { fields: [] } }),
  'GET /api/campaigns?archived=false': () => ({ status: 200, body: { campaigns: [] } }),
};

function open(role: OrganisationRole, list = [summary]) {
  const posted: unknown[] = [];
  const fetch = routeFetch({
    ...lookups,
    'GET /api/automations': () => ({ status: 200, body: list }),
    'POST /api/automations': (body) => {
      posted.push(body);
      return { status: 201, body: { id: AUTOMATION_ID } };
    },
  });
  const { router } = renderRoutes(
    [
      { path: '/app/automations', element: <AutomationsPage /> },
      { path: '/app/automations/:id', element: <p>Opened</p> },
    ],
    '/app/automations',
    (client) => client.setQueryData(['me'], meAs(role)),
  );
  return { fetch, posted, router };
}

describe('AutomationsPage', () => {
  it('lists automations with their trigger and progress', async () => {
    open('owner');
    expect(await screen.findByRole('link', { name: 'Welcome series' })).toHaveAttribute(
      'href',
      `/app/automations/${AUTOMATION_ID}`,
    );
    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(
      screen.getByText(/When someone subscribes to the audience · Newsletter/),
    ).toBeInTheDocument();
    expect(screen.getByText('In progress').nextSibling).toHaveTextContent('4');
    expect(screen.getByText('Failed').nextSibling).toHaveTextContent('1');
  });

  it('creates an automation for an audience and a trigger', async () => {
    const { posted, router } = open('marketing_manager', []);
    expect(await screen.findByText('No automations yet')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'New automation' }));
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'VIP welcome' } });
    await waitFor(() => expect(screen.getByLabelText('Audience')).toHaveValue(AUDIENCE_ID));
    fireEvent.change(screen.getByLabelText('Starts when a contact'), {
      target: { value: 'tag_added' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create automation' }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/app/automations/${AUTOMATION_ID}`),
    );
    expect(posted).toEqual([
      {
        name: 'VIP welcome',
        audienceId: AUDIENCE_ID,
        trigger: { type: 'tag_added', tagId: tagsBody.tags[0]!.id },
      },
    ]);
  });

  it('chooses the first audience even when the list arrives after the dialog opened', async () => {
    let calls = 0;
    routeFetch({
      ...lookups,
      // Empty at first (a list cached before the audience was made), then refreshed.
      'GET /api/audiences': () => {
        calls += 1;
        return { status: 200, body: calls === 1 ? { audiences: [] } : audiencesBody };
      },
      'GET /api/automations': () => ({ status: 200, body: [] }),
    });
    let client: QueryClient | undefined;
    renderRoutes(
      [{ path: '/app/automations', element: <AutomationsPage /> }],
      '/app/automations',
      (c) => {
        client = c;
        c.setQueryData(['me'], meAs('owner'));
      },
    );
    expect(await screen.findByText('No automations yet')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'New automation' }));
    expect(await screen.findByText('Create an audience under Contacts first.')).toBeInTheDocument();
    await client!.invalidateQueries();
    await waitFor(() => expect(screen.getByLabelText('Audience')).toHaveValue(AUDIENCE_ID));
  });

  it('hides creation from roles that cannot edit automations', async () => {
    open('campaign_manager');
    expect(await screen.findByRole('link', { name: 'Welcome series' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New automation' })).not.toBeInTheDocument();
  });
});
