import { fireEvent, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  conditionEnd,
  conditionStart,
  starterDocument,
  type EmailPreview,
  type EmailRow,
  type RowCondition,
} from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../../test-utils';
import { meAs } from '../../contacts/fixtures.test-helpers';
import { BuilderContext, type BuilderContextValue } from './context';
import { PreviewPane } from './PreviewPane';
import { ShowToSection } from './ShowToSection';

afterEach(() => vi.unstubAllGlobals());

const fields = {
  'GET /api/custom-fields': () => ({
    status: 200,
    body: {
      fields: [
        { id: 'f1', key: 'plan', label: 'Plan', type: 'text' },
        { id: 'f2', key: 'newsletter', label: 'Newsletter', type: 'boolean' },
        { id: 'f3', key: 'joined', label: 'Joined', type: 'date' },
      ],
    },
  }),
};

function Harness({
  seen,
  initial,
}: {
  seen: Array<RowCondition | undefined>;
  initial?: RowCondition;
}) {
  const [row, setRow] = useState<EmailRow>({ ...starterDocument().rows[0]!, showIf: initial });
  const ctx = {
    mergeTags: [
      'contact.email',
      'contact.first_name',
      'contact.plan',
      'contact.newsletter',
      'contact.joined',
      'organisation.name',
    ],
  } as unknown as BuilderContextValue;
  return (
    <BuilderContext.Provider value={ctx}>
      <ShowToSection
        row={row}
        onChange={(showIf) => {
          seen.push(showIf);
          setRow((r) => ({ ...r, showIf }));
        }}
      />
    </BuilderContext.Provider>
  );
}

describe('Show to (conditional rows)', () => {
  it('builds a rule from contact fields only, in words, and can go back to everyone', async () => {
    routeFetch(fields);
    const seen: Array<RowCondition | undefined> = [];
    renderRoutes([{ path: '/', element: <Harness seen={seen} /> }], '/', (c) =>
      c.setQueryData(['me'], meAs('designer')),
    );
    fireEvent.change(screen.getByLabelText('Who sees this section'), { target: { value: 'some' } });
    const rule = await screen.findByRole('group', { name: 'Rule 1' });
    const field = within(rule).getByLabelText('Field');
    // Contact fields only, with their labels; not the organisation or links.
    await within(field).findByRole('option', { name: 'Plan' });
    expect(
      within(field)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Email', 'First name', 'Plan', 'Newsletter', 'Joined']);
    fireEvent.change(field, { target: { value: 'contact.plan' } });
    fireEvent.change(within(rule).getByLabelText('Value'), { target: { value: 'Pro' } });
    expect(screen.getByText(/Shown only to contacts where Plan is “Pro”/)).toBeInTheDocument();

    // A second rule, matched with "any"; an operator without a value hides the value box.
    fireEvent.click(screen.getByRole('button', { name: 'Add a rule' }));
    const second = screen.getByRole('group', { name: 'Rule 2' });
    fireEvent.change(within(second).getByLabelText('Condition'), { target: { value: 'is_set' } });
    expect(within(second).queryByLabelText('Value')).toBeNull();
    fireEvent.change(screen.getByLabelText('Match'), { target: { value: 'any' } });
    expect(seen.at(-1)).toEqual({
      match: 'any',
      rules: [
        { field: 'contact.plan', op: 'is', value: 'Pro' },
        { field: 'contact.email', op: 'is_set', value: '' },
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Remove rule 2' }));
    expect(screen.queryByLabelText('Match')).toBeNull();

    fireEvent.change(screen.getByLabelText('Who sees this section'), { target: { value: 'all' } });
    expect(seen.at(-1)).toBeUndefined();
    expect(screen.queryByRole('list', { name: 'Rules' })).toBeNull();
  });

  it('offers Yes or No for yes/no fields, a format for dates, and clears values no longer used', async () => {
    routeFetch(fields);
    const seen: Array<RowCondition | undefined> = [];
    renderRoutes(
      [
        {
          path: '/',
          element: (
            <Harness
              seen={seen}
              initial={{
                match: 'all',
                rules: [{ field: 'contact.plan', op: 'is', value: 'Pro' }],
              }}
            />
          ),
        },
      ],
      '/',
      (c) => c.setQueryData(['me'], meAs('designer')),
    );
    const rule = screen.getByRole('group', { name: 'Rule 1' });
    await within(rule).findByRole('option', { name: 'Newsletter' });
    // An operator without a value drops the value it had.
    fireEvent.change(within(rule).getByLabelText('Condition'), { target: { value: 'is_set' } });
    expect(seen.at(-1)?.rules[0]).toEqual({ field: 'contact.plan', op: 'is_set', value: '' });
    fireEvent.change(within(rule).getByLabelText('Condition'), { target: { value: 'is' } });

    fireEvent.change(within(rule).getByLabelText('Field'), {
      target: { value: 'contact.newsletter' },
    });
    expect(seen.at(-1)?.rules[0]).toEqual({ field: 'contact.newsletter', op: 'is', value: 'Yes' });
    const ops = within(within(rule).getByLabelText('Condition')).getAllByRole('option');
    expect(ops.map((o) => o.textContent)).not.toContain('contains');
    fireEvent.change(within(rule).getByLabelText('Value'), { target: { value: 'No' } });
    expect(seen.at(-1)?.rules[0]?.value).toBe('No');

    fireEvent.change(within(rule).getByLabelText('Field'), { target: { value: 'contact.joined' } });
    expect(seen.at(-1)?.rules[0]?.value).toBe('');
    expect(within(rule).getByPlaceholderText('YYYY-MM-DD')).toBeInTheDocument();
  });

  it('shows a rule on a field that no longer exists as missing', async () => {
    routeFetch(fields);
    renderRoutes(
      [
        {
          path: '/',
          element: (
            <Harness
              seen={[]}
              initial={{
                match: 'all',
                rules: [{ field: 'contact.tier', op: 'is_set', value: '' }],
              }}
            />
          ),
        },
      ],
      '/',
      (c) => c.setQueryData(['me'], meAs('designer')),
    );
    const field = within(screen.getByRole('group', { name: 'Rule 1' })).getByLabelText('Field');
    expect(field).toHaveDisplayValue('tier (missing)');
  });
});

describe('preview of conditional rows', () => {
  it('shows every section, or only those a contact with given values would see', async () => {
    const nonce = '0123456789abcdef';
    const doc = starterDocument();
    doc.rows[0]!.showIf = {
      match: 'all',
      rules: [{ field: 'contact.plan', op: 'is', value: 'Pro' }],
    };
    const result: EmailPreview = {
      html: `<p>Hi</p>${conditionStart(nonce, 0)}<p>Pro news</p>${conditionEnd(nonce, 0)}`,
      text: `Hi\n\n${conditionStart(nonce, 0)}Pro news${conditionEnd(nonce, 0)}`,
      issues: [],
      sizeBytes: 100,
      merge: { nonce, fields: [], conditions: [doc.rows[0]!.showIf] },
    } as EmailPreview;
    routeFetch({ ...fields, 'POST /api/email/preview': () => ({ status: 200, body: result }) });
    renderRoutes(
      [
        {
          path: '/',
          element: <PreviewPane doc={doc} device="desktop" organisationName="Acme" />,
        },
      ],
      '/',
      (c) => c.setQueryData(['me'], meAs('designer')),
    );
    const frame = () => screen.getByTitle('Email preview').getAttribute('srcdoc') ?? '';
    await vi.waitFor(() => expect(frame()).toContain('Pro news'), { timeout: 3000 });
    expect(frame()).not.toContain('{{mlr-');

    fireEvent.change(screen.getByLabelText('Sections'), { target: { value: 'contact' } });
    expect(frame()).not.toContain('Pro news');
    fireEvent.change(await screen.findByLabelText('Plan'), { target: { value: 'pro' } });
    expect(frame()).toContain('Pro news');
  });
});
