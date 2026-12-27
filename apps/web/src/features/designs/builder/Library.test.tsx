import { screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { starterDocument } from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../../test-utils';
import { meAs } from '../../contacts/fixtures.test-helpers';
import { BuilderContext, type BuilderContextValue } from './context';
import { Library } from './Library';
import { initialState } from './model';

afterEach(() => vi.unstubAllGlobals());

function show(allowRss: boolean) {
  routeFetch({ 'GET /api/sections': () => ({ status: 200, body: { sections: [] } }) });
  const ctx = {
    state: initialState(starterDocument()),
    dispatch: () => {},
    setDrag: () => {},
    setDropTarget: () => {},
    allowRss,
  } as unknown as BuilderContextValue;
  renderRoutes(
    [
      {
        path: '/',
        element: (
          <BuilderContext.Provider value={ctx}>
            <Library />
          </BuilderContext.Provider>
        ),
      },
    ],
    '/',
    (c) => c.setQueryData(['me'], meAs('designer')),
  );
}

describe('the component library (ADR-0029)', () => {
  it('offers the RSS posts block only in an RSS campaign’s email', () => {
    show(false);
    expect(screen.getByRole('button', { name: 'Add Heading' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add RSS posts' })).not.toBeInTheDocument();
  });

  it('shows it in an RSS campaign', () => {
    show(true);
    expect(screen.getByRole('button', { name: 'Add RSS posts' })).toBeInTheDocument();
  });
});
