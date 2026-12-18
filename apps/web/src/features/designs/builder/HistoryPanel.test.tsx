import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DesignVersionSummary } from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../../test-utils';
import { meAs } from '../../contacts/fixtures.test-helpers';
import { HistoryPanel } from './HistoryPanel';

afterEach(() => vi.unstubAllGlobals());

const DESIGN = '77777777-7777-4777-8777-777777777777';
const VERSION = '88888888-8888-4888-8888-888888888888';
const version: DesignVersionSummary = {
  id: VERSION,
  kind: 'named',
  label: 'Approved',
  revision: 2,
  createdAt: new Date().toISOString(),
  createdBy: null,
};

function open(restoreStatus: number) {
  const sent: unknown[] = [];
  routeFetch({
    [`GET /api/designs/${DESIGN}/versions`]: () => ({
      status: 200,
      body: { versions: [version] },
    }),
    [`POST /api/designs/${DESIGN}/versions/${VERSION}/restore`]: (body) => {
      sent.push(body);
      return restoreStatus === 200
        ? { status: 200, body: { revision: 8, updatedAt: new Date().toISOString() } }
        : {
            status: restoreStatus,
            body: { error: { code: 'REVISION_CONFLICT', message: 'Someone else saved first.' } },
          };
    },
  });
  const calls: string[] = [];
  const settle = vi.fn(async () => {
    calls.push('settle');
    return 7;
  });
  renderRoutes(
    [
      {
        path: '/',
        element: (
          <HistoryPanel
            designId={DESIGN}
            readOnly={false}
            organisationName="Acme"
            settle={settle}
            onRestoring={(r) => calls.push(`restoring:${r}`)}
            onRestored={() => calls.push('restored')}
          />
        ),
      },
    ],
    '/',
    (client) => client.setQueryData(['me'], meAs('designer')),
  );
  return { sent, calls };
}

async function restore() {
  fireEvent.click(await screen.findByRole('button', { name: 'Restore' }));
  fireEvent.click(screen.getByRole('button', { name: 'Replace the current design' }));
}

describe('HistoryPanel', () => {
  it('saves pending changes, locks editing, then restores from the saved revision', async () => {
    const { sent, calls } = open(200);
    await restore();
    await waitFor(() => expect(calls).toEqual(['settle', 'restoring:true', 'restored']));
    expect(sent).toEqual([{ revision: 7 }]);
  });

  it('unlocks editing and explains when the restore is refused', async () => {
    const { calls } = open(409);
    await restore();
    expect(await screen.findByText('Someone else saved first.')).toBeInTheDocument();
    expect(calls).toEqual(['settle', 'restoring:true', 'restoring:false']);
  });
});
