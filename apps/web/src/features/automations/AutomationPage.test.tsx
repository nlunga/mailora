import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AutomationDetail, AutomationGraph, OrganisationRole } from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../test-utils';
import { audiencesBody, meAs, tagsBody } from '../contacts/fixtures.test-helpers';
import AutomationPage from './AutomationPage';
import { AUTOMATION_ID, detail, email } from './fixtures.test-helpers';

afterEach(() => vi.unstubAllGlobals());

const NEW_EMAIL = '88888888-8888-4888-8888-888888888888';

function open(role: OrganisationRole, initial: AutomationDetail = detail()) {
  let current = initial;
  const saves: Array<{ revision: number; graph: AutomationGraph }> = [];
  const actions: string[] = [];
  const fetch = routeFetch({
    'GET /api/audiences': () => ({ status: 200, body: audiencesBody }),
    'GET /api/tags': () => ({ status: 200, body: tagsBody }),
    'GET /api/custom-fields': () => ({ status: 200, body: { fields: [] } }),
    'GET /api/campaigns?archived=false': () => ({ status: 200, body: { campaigns: [] } }),
    [`GET /api/automations/${AUTOMATION_ID}`]: () => ({ status: 200, body: current }),
    [`PATCH /api/automations/${AUTOMATION_ID}`]: (body) => {
      const b = body as { revision: number; graph: AutomationGraph };
      saves.push(b);
      current = { ...current, graph: b.graph, revision: current.revision + 1 };
      return { status: 200, body: { revision: current.revision } };
    },
    [`POST /api/automations/${AUTOMATION_ID}/publish`]: () => {
      actions.push('publish');
      current = { ...current, status: 'active' };
      return { status: 200, body: current };
    },
    [`POST /api/automations/${AUTOMATION_ID}/emails`]: () => {
      const created = {
        ...email,
        campaignId: NEW_EMAIL,
        name: 'Welcome series: email 2',
        subject: '',
      };
      current = { ...current, emails: [...current.emails, created] };
      return { status: 201, body: created };
    },
    [`GET /api/automations/${AUTOMATION_ID}/runs`]: () => ({
      status: 200,
      body: {
        runs: [
          {
            id: 9,
            contact: { id: 'c1', email: 'ann@example.org', name: 'Ann' },
            status: 'failed',
            nodeId: 'ntag',
            wakeAt: null,
            enteredAt: '2026-12-01T10:00:00Z',
            finishedAt: '2026-12-03T10:00:00Z',
            reason: 'Webhook: The address replied HTTP 503.',
            attempts: 5,
          },
          {
            id: 10,
            contact: { id: 'c2', email: 'bob@example.org', name: 'Bob' },
            status: 'completed',
            nodeId: null,
            wakeAt: null,
            enteredAt: '2026-01-05T10:00:00Z',
            finishedAt: '2026-01-06T10:00:00Z',
            reason: null,
            attempts: 0,
          },
        ],
        next: null,
      },
    }),
    [`GET /api/automations/${AUTOMATION_ID}/runs/9/steps`]: () => ({ status: 200, body: [] }),
    [`GET /api/automations/${AUTOMATION_ID}/runs/10/steps`]: () => ({ status: 200, body: [] }),
    [`POST /api/automations/${AUTOMATION_ID}/runs/9/retry`]: () => {
      actions.push('retry');
      return { status: 204 };
    },
  });
  renderRoutes(
    [{ path: '/app/automations/:id', element: <AutomationPage /> }],
    `/app/automations/${AUTOMATION_ID}`,
    (client) => client.setQueryData(['me'], meAs(role)),
  );
  return { fetch, saves, actions };
}

const workflow = () => screen.getByLabelText('Workflow');
const stepOrder = () =>
  within(workflow())
    .getAllByRole('button')
    .map((b) => b.textContent ?? '')
    .filter((t) => /^(Send email|Wait|Add tag|If \/ else)/.test(t));

describe('AutomationPage', () => {
  it('draws the trigger and steps with their progress', async () => {
    open('owner');
    expect(await screen.findByText('When someone subscribes to the audience')).toBeInTheDocument();
    expect(within(workflow()).getByText('Welcome aboard')).toBeInTheDocument();
    expect(within(workflow()).getByText('Wait 2 days')).toBeInTheDocument();
    expect(await within(workflow()).findByText('Add “VIP”')).toBeInTheDocument();
    expect(within(workflow()).getByText('3 here now · 5 done')).toBeInTheDocument();
    expect(screen.getByText('Ready to publish.')).toBeInTheDocument();
  });

  it('adds a step from the + menu, saves with the revision, then publishes', async () => {
    const { saves, actions } = open('owner');
    await screen.findByText('Wait 2 days');
    fireEvent.click(screen.getByRole('button', { name: 'Add a step at the start' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Wait' }));
    expect(screen.getByText('Not saved')).toBeInTheDocument();
    // The new step is selected for editing.
    fireEvent.change(screen.getByLabelText('Wait for'), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('Unit'), { target: { value: 'hours' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0]!.revision).toBe(3);
    const first = saves[0]!.graph.nodes.find((n) => n.id === saves[0]!.graph.start)!;
    expect(first).toEqual(
      expect.objectContaining({
        type: 'wait',
        config: { amount: 3, unit: 'hours' },
        next: 'nemail',
      }),
    );
    await waitFor(() => expect(screen.queryByText('Not saved')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(actions).toEqual(['publish']));
  });

  it('waits for a save in progress before publishing, so it never saves twice', async () => {
    let current = detail();
    const saves: number[] = [];
    const actions: string[] = [];
    const answer = routeFetch({
      'GET /api/audiences': () => ({ status: 200, body: audiencesBody }),
      'GET /api/tags': () => ({ status: 200, body: tagsBody }),
      'GET /api/custom-fields': () => ({ status: 200, body: { fields: [] } }),
      'GET /api/campaigns?archived=false': () => ({ status: 200, body: { campaigns: [] } }),
      [`GET /api/automations/${AUTOMATION_ID}`]: () => ({ status: 200, body: current }),
      [`PATCH /api/automations/${AUTOMATION_ID}`]: (body) => {
        const sent = body as { revision: number; graph: AutomationGraph };
        saves.push(sent.revision);
        if (sent.revision !== current.revision)
          return { status: 409, body: { error: { code: 'CONFLICT' } } };
        current = { ...current, graph: sent.graph, revision: current.revision + 1 };
        return { status: 200, body: { revision: current.revision } };
      },
      [`POST /api/automations/${AUTOMATION_ID}/publish`]: () => {
        actions.push('publish');
        current = { ...current, status: 'active' };
        return { status: 200, body: current };
      },
    });
    // The refetch after the save is held until released: the save is still in progress.
    let release: (() => void) | undefined;
    let loaded = false;
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const detailGet =
        String(input) === `/api/automations/${AUTOMATION_ID}` && (init?.method ?? 'GET') === 'GET';
      if (detailGet && loaded && !release)
        return new Promise<Response>((resolve) => {
          release = () => resolve(answer(input, init));
        });
      if (detailGet) loaded = true;
      return answer(input, init);
    });
    renderRoutes(
      [{ path: '/app/automations/:id', element: <AutomationPage /> }],
      `/app/automations/${AUTOMATION_ID}`,
      (c) => c.setQueryData(['me'], meAs('owner')),
    );
    await screen.findByText('Wait 2 days');
    fireEvent.click(screen.getByRole('button', { name: 'Add a step at the start' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Wait' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(release).toBeDefined());
    // Saved, the new revision not yet here: Publish waits rather than saving again.
    expect(screen.getByRole('button', { name: 'Publish' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    fireEvent.click(screen.getByRole('button', { name: /Save/ }));
    release!();
    await waitFor(() => expect(screen.queryByText('Not saved')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(actions).toEqual(['publish']));
    expect(saves).toEqual([3]);
  });

  it('creates the email first when adding a “Send email” step, and saves straight away', async () => {
    const { saves } = open('owner');
    await screen.findByText('Wait 2 days');
    fireEvent.click(screen.getByRole('button', { name: 'Add a step after “Wait 2 days”' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Send email' }));
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0]!.graph.nodes).toContainEqual(
      expect.objectContaining({ type: 'send_email', config: { campaignId: NEW_EMAIL } }),
    );
  });

  it('moves a step with the keyboard alternative and by dragging', async () => {
    open('owner');
    await screen.findByText('Wait 2 days');
    expect(stepOrder().map((t) => t.slice(0, 8))).toEqual(['Send ema', 'WaitWait', 'Add tagA']);
    // Keyboard: select the tag step, "Move", then "Move here" at the start.
    fireEvent.click(await within(workflow()).findByText('Add “VIP”'));
    fireEvent.click(screen.getByRole('button', { name: 'Move' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move here: at the start' }));
    await waitFor(() =>
      expect(stepOrder().map((t) => t.slice(0, 7))).toEqual(['Add tag', 'Send em', 'WaitWai']),
    );
    // Drag: the wait step onto the start.
    const wait = within(workflow()).getByText('Wait 2 days').closest('button')!;
    const data = new Map<string, string>();
    const dataTransfer = {
      setData: (k: string, v: string) => data.set(k, v),
      getData: (k: string) => data.get(k) ?? '',
      effectAllowed: '',
      dropEffect: '',
    };
    fireEvent.dragStart(wait, { dataTransfer });
    const start = screen.getByRole('button', { name: 'Add a step at the start' }).parentElement!;
    fireEvent.dragOver(start, { dataTransfer });
    fireEvent.drop(start, { dataTransfer });
    await waitFor(() => expect(stepOrder()[0]).toMatch(/^Wait/));
  });

  it('shows problems and blocks publishing while there are errors', async () => {
    open(
      'owner',
      detail({
        issues: [
          {
            severity: 'error',
            nodeId: 'nemail',
            code: 'EMAIL_SUBJECT_MISSING',
            message: 'Enter a subject line.',
          },
        ],
      }),
    );
    expect(await screen.findByText('1 problem')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Publish' })).toBeDisabled();
    fireEvent.click(within(workflow()).getByText('Welcome aboard'));
    expect(screen.getByText('Enter a subject line.')).toBeInTheDocument();
  });

  it('is read only without edit rights, and lists the execution history with retries', async () => {
    const { actions } = open('marketing_manager', detail({ status: 'active' }));
    await screen.findByText('Wait 2 days');
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    expect(await screen.findByRole('link', { name: 'Ann' })).toBeInTheDocument();
    expect(screen.getByText('Webhook: The address replied HTTP 503.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(actions).toEqual(['retry']));
  });

  it('says why a run finished long ago shows no steps (AUD-202)', async () => {
    open('marketing_manager', detail({ status: 'active' }));
    await screen.findByText('Wait 2 days');
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    await screen.findByRole('link', { name: 'Bob' });
    const [recent, old] = screen.getAllByRole('button', { name: /^Steps/ });
    fireEvent.click(recent!);
    expect(await screen.findByText('No steps yet.')).toBeInTheDocument();
    fireEvent.click(old!);
    expect(
      await screen.findByText('Step details are kept for 90 days after a run finishes.'),
    ).toBeInTheDocument();
  });

  it('offers no editing to read-only roles', async () => {
    open('analyst');
    await screen.findByText('Wait 2 days');
    expect(screen.queryByRole('button', { name: /Add a step/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Publish' })).not.toBeInTheDocument();
  });
});
