import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FORM_TEMPLATES,
  formInputSchema,
  type FormDetail,
  type FormSummary,
  type OrganisationRole,
} from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../test-utils';
import { AUDIENCE_ID, audiencesBody, meAs, tagsBody } from '../contacts/fixtures.test-helpers';
import FormPage from './FormPage';
import FormsPage from './FormsPage';

afterEach(() => vi.unstubAllGlobals());

const FORM_ID = '0b9a4c8e-1d2f-4a3b-9c5d-6e7f8a9b0c1d';
const NEW_FIELD = '1c9a4c8e-1d2f-4a3b-9c5d-6e7f8a9b0c1d';
const PUBLIC_ID = 'Ab12Cd34Ef56Gh78';

const summary: FormSummary = {
  id: FORM_ID,
  name: 'Footer sign-up',
  kind: 'embedded',
  status: 'published',
  publicId: PUBLIC_ID,
  audienceId: AUDIENCE_ID,
  audienceName: 'Newsletter',
  views: 200,
  submissions: 15,
  updatedAt: new Date().toISOString(),
};

const template = FORM_TEMPLATES.find((t) => t.key === 'newsletter')!;
const definition = formInputSchema.parse({
  name: 'Footer sign-up',
  audienceId: AUDIENCE_ID,
  ...template.build(),
});
const detail: FormDetail = {
  ...definition,
  id: FORM_ID,
  status: 'draft',
  publicId: PUBLIC_ID,
  revision: 3,
  createdAt: summary.updatedAt,
  updatedAt: summary.updatedAt,
  publishedAt: null,
};

const lookups = {
  'GET /api/audiences': () => ({ status: 200, body: audiencesBody }),
  'GET /api/tags': () => ({ status: 200, body: tagsBody }),
  'GET /api/custom-fields': () => ({ status: 200, body: { fields: [] } }),
};

describe('FormsPage', () => {
  function open(role: OrganisationRole, list = [summary]) {
    const posted: unknown[] = [];
    routeFetch({
      ...lookups,
      'GET /api/forms': () => ({ status: 200, body: list }),
      'POST /api/forms': (body) => {
        posted.push(body);
        return { status: 201, body: { id: FORM_ID } };
      },
    });
    const { router } = renderRoutes(
      [
        { path: '/app/forms', element: <FormsPage /> },
        { path: '/app/forms/:id', element: <p>Opened</p> },
      ],
      '/app/forms',
      (client) => client.setQueryData(['me'], meAs(role)),
    );
    return { posted, router };
  }

  it('lists forms with views, sign-ups and conversion', async () => {
    open('owner');
    expect(await screen.findByRole('link', { name: 'Footer sign-up' })).toHaveAttribute(
      'href',
      `/app/forms/${FORM_ID}`,
    );
    expect(screen.getByText('Published')).toBeInTheDocument();
    expect(screen.getByText('Conversion').nextSibling).toHaveTextContent('7.5%');
  });

  it('creates a form from a template', async () => {
    const { posted, router } = open('marketing_manager', []);
    expect(await screen.findByText('No forms yet')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'New form' }));
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Pop-up' } });
    fireEvent.click(screen.getByRole('radio', { name: /Pop-up offer/ }));
    await waitFor(() =>
      expect(screen.getByLabelText('Audience people subscribe to')).toHaveValue(AUDIENCE_ID),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Create form' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/app/forms/${FORM_ID}`));
    expect(posted[0]).toMatchObject({ name: 'Pop-up', kind: 'popup', audienceId: AUDIENCE_ID });
  });

  it('hides creating from read-only members', async () => {
    open('read_only');
    await screen.findByRole('link', { name: 'Footer sign-up' });
    expect(screen.queryByRole('button', { name: 'New form' })).not.toBeInTheDocument();
  });
});

describe('FormPage', () => {
  function open(role: OrganisationRole, form: FormDetail = detail) {
    const saved: unknown[] = [];
    const actions: string[] = [];
    const fields: Array<{ label: string; key: string; type: string }> = [];
    routeFetch({
      ...lookups,
      'GET /api/custom-fields': () => ({
        status: 200,
        body: { fields: fields.map((f) => ({ ...f, id: NEW_FIELD })) },
      }),
      'POST /api/custom-fields': (body) => {
        fields.push(body as (typeof fields)[number]);
        return { status: 201, body: { id: NEW_FIELD } };
      },
      [`GET /api/forms/${FORM_ID}`]: () => ({ status: 200, body: form }),
      [`GET /api/forms/${FORM_ID}/stats?days=30`]: () => ({
        status: 200,
        body: {
          days: [],
          totals: { views: 40, submissions: 10, newContacts: 8, confirmations: 6 },
        },
      }),
      [`PUT /api/forms/${FORM_ID}`]: (body) => {
        saved.push(body);
        return { status: 200, body: { ...form, revision: form.revision + 1 } };
      },
      [`POST /api/forms/${FORM_ID}/publish`]: () => {
        actions.push('publish');
        return { status: 200, body: { ...form, status: 'published' } };
      },
    });
    renderRoutes(
      [{ path: '/app/forms/:id', element: <FormPage /> }],
      `/app/forms/${FORM_ID}`,
      (client) => client.setQueryData(['me'], meAs(role)),
    );
    return { saved, actions, fields };
  }

  it('edits the text, previews it and saves with the revision', async () => {
    const { saved } = open('owner');
    const heading = await screen.findByLabelText('Heading');
    fireEvent.change(heading, { target: { value: 'Get the news' } });
    expect(screen.getByLabelText('Form preview')).toHaveTextContent('Get the news');
    // Publishing waits for the save.
    expect(screen.getByRole('button', { name: 'Publish' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]).toMatchObject({ revision: 3, form: { content: { heading: 'Get the news' } } });
  });

  it('shows invalid addresses and domains before saving', async () => {
    open('owner');
    fireEvent.change(await screen.findByLabelText('Then'), { target: { value: 'redirect' } });
    fireEvent.change(screen.getByLabelText("Your page's address"), {
      target: { value: 'http://example.com' },
    });
    expect(screen.getByText('Use a full address starting with https://')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Allowed websites (optional)'), {
      target: { value: 'https://bad' },
    });
    expect(screen.getByText(/Use a domain such as example.com/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
  });

  it('adds, moves and removes fields', async () => {
    const { saved } = open('owner');
    fireEvent.change(await screen.findByLabelText('Add a field'), {
      target: { value: 'last_name' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Move Last name up' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove First name' }));
    expect(screen.queryByRole('button', { name: 'Remove Email' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(saved).toHaveLength(1));
    const fields = (saved[0] as { form: { fields: Array<{ key: string }> } }).form.fields;
    expect(fields.map((f) => f.key)).toEqual(['email', 'last_name']);
  });

  it('adds a drop-down question, making a contact field for its answers', async () => {
    const { saved, fields } = open('owner');
    fireEvent.click(await screen.findByRole('button', { name: 'Drop-down list' }));
    fireEvent.change(screen.getByLabelText('Question'), { target: { value: 'T-shirt size' } });
    const add = screen.getByRole('button', { name: 'Add question' });
    expect(add).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Choices'), { target: { value: 'Small\nLarge\n' } });
    fireEvent.click(add);
    expect(await screen.findByLabelText('Show T-shirt size as')).toHaveValue('select');
    expect(fields[0]).toMatchObject({ label: 'T-shirt size', key: 't_shirt_size', type: 'text' });
    expect(screen.getByLabelText('Form preview')).toHaveTextContent('T-shirt size (optional)');

    // Another way to ask the same, with the choices kept.
    fireEvent.change(screen.getByLabelText('Show T-shirt size as'), { target: { value: 'radio' } });
    expect(screen.getByLabelText('Form preview')).toHaveTextContent('Small Large');
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect((saved[0] as { form: { fields: unknown[] } }).form.fields.at(-1)).toMatchObject({
      label: 'T-shirt size',
      input: 'radio',
      options: ['Small', 'Large'],
    });
  });

  it('gives the embed code, hosted page and figures, and publishes', async () => {
    const { actions } = open('owner');
    expect(await screen.findByText(`${window.location.origin}/f/${PUBLIC_ID}`)).toBeInTheDocument();
    expect(screen.getByText(/data-mailora-form="Ab12Cd34Ef56Gh78"/)).toBeInTheDocument();
    expect(screen.getByText('Publish the form to make these work.')).toBeInTheDocument();
    expect(await screen.findByText('25%')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(actions).toEqual(['publish']));
  });

  it('is read-only without contacts:write', async () => {
    open('read_only');
    expect(await screen.findByLabelText('Heading')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Publish' })).not.toBeInTheDocument();
  });
});
