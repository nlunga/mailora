import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderRoutes, routeFetch } from '../../test-utils';
import UnsubscribePage from './UnsubscribePage';

afterEach(() => vi.unstubAllGlobals());

const TOKEN = 'A'.repeat(87);

function open(info: { status: number; body: unknown }) {
  const posted: unknown[] = [];
  let unsubscribed = false;
  routeFetch({
    [`GET /api/unsubscribe/${TOKEN}`]: () =>
      info.status === 200 && unsubscribed
        ? { status: 200, body: { ...(info.body as object), unsubscribed: true } }
        : info,
    [`POST /api/unsubscribe/${TOKEN}`]: (body) => {
      posted.push(body);
      unsubscribed = true;
      return { status: 200, body: { unsubscribed: true } };
    },
  });
  renderRoutes(
    [{ path: '/unsubscribe/:token', element: <UnsubscribePage /> }],
    `/unsubscribe/${TOKEN}`,
  );
  return posted;
}

describe('UnsubscribePage', () => {
  it('asks first, then unsubscribes with one click', async () => {
    const posted = open({
      status: 200,
      body: { organisationName: 'Acme', audienceName: 'Newsletter', unsubscribed: false },
    });
    expect(await screen.findByRole('heading', { name: 'Unsubscribe?' })).toBeInTheDocument();
    expect(screen.getByText('Acme – Newsletter')).toBeInTheDocument();
    // Opening the page sends nothing.
    expect(posted).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Unsubscribe' }));
    expect(await screen.findByRole('heading', { name: 'You’re unsubscribed' })).toBeInTheDocument();
    await waitFor(() => expect(posted).toHaveLength(1));
  });

  it('says so when already unsubscribed', async () => {
    open({
      status: 200,
      body: { organisationName: 'Acme', audienceName: null, unsubscribed: true },
    });
    expect(await screen.findByRole('heading', { name: 'You’re unsubscribed' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Unsubscribe' })).not.toBeInTheDocument();
  });

  it('explains a link that does not work', async () => {
    open({
      status: 400,
      body: { error: { code: 'INVALID_LINK', message: 'This unsubscribe link is not valid.' } },
    });
    expect(
      await screen.findByRole('heading', { name: 'This link does not work' }),
    ).toBeInTheDocument();
    expect(screen.getByText('This unsubscribe link is not valid.')).toBeInTheDocument();
  });
});
