import { fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderRoutes, routeFetch } from '../../test-utils';
import NewContactPage from './NewContactPage';
import { AUDIENCE_ID, FIELD_ID, audiencesBody, meAs, tagsBody } from './fixtures.test-helpers';

afterEach(() => vi.unstubAllGlobals());

function open(onCreate: (body: unknown) => { status: number; body?: unknown }) {
  routeFetch({
    'GET /api/audiences': () => ({ status: 200, body: audiencesBody }),
    'GET /api/tags': () => ({ status: 200, body: tagsBody }),
    'GET /api/custom-fields': () => ({
      status: 200,
      body: { fields: [{ id: FIELD_ID, key: 'seats', label: 'Seats', type: 'number' }] },
    }),
    'POST /api/contacts': onCreate,
  });
  return renderRoutes(
    [
      { path: '/app/contacts/new', element: <NewContactPage /> },
      { path: '/app/contacts/:id', element: <p>Contact page</p> },
    ],
    '/app/contacts/new',
    (client) => client.setQueryData(['me'], meAs('owner')),
  );
}

describe('NewContactPage', () => {
  it('asks for consent before subscribing, then sends typed values', async () => {
    let sent: Record<string, unknown> | undefined;
    open((body) => {
      sent = body as Record<string, unknown>;
      return { status: 201, body: { id: 'new-id' } };
    });
    fireEvent.change(await screen.findByLabelText('Email'), {
      target: { value: 'Ada@Example.com' },
    });
    fireEvent.change(await screen.findByLabelText('Seats'), { target: { value: '12' } });
    fireEvent.click(await screen.findByLabelText('VIP'));
    fireEvent.change(await screen.findByLabelText('Newsletter'), {
      target: { value: 'subscribed' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add contact' }));
    expect(
      await screen.findByText('Confirm you have permission to email this person'),
    ).toBeInTheDocument();
    expect(sent).toBeUndefined();

    fireEvent.click(screen.getByLabelText(/gave permission to receive email/));
    fireEvent.click(screen.getByRole('button', { name: 'Add contact' }));
    expect(await screen.findByText('Contact page')).toBeInTheDocument();
    expect(sent).toMatchObject({
      email: 'ada@example.com',
      attributes: { [FIELD_ID]: 12 },
      tagIds: [tagsBody.tags[0]!.id],
      subscriptions: [{ audienceId: AUDIENCE_ID, status: 'subscribed' }],
      consentAttested: true,
    });
  });

  it('points to the existing contact when the email is taken', async () => {
    open(() => ({
      status: 409,
      body: {
        error: {
          code: 'CONTACT_EXISTS',
          message: 'A contact with this email already exists.',
          fieldErrors: { email: ['A contact with this email already exists'] },
        },
      },
    }));
    fireEvent.change(await screen.findByLabelText('Email'), {
      target: { value: 'taken@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add contact' }));
    expect(await screen.findByText('A contact with this email already exists')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Find it in your contacts' })).toHaveAttribute(
      'href',
      '/app/contacts?search=taken%40example.com',
    );
  });
});
