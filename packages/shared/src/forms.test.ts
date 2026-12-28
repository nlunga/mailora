import { describe, expect, it } from 'vitest';
import {
  FORM_TEMPLATES,
  formDomainSchema,
  formInputSchema,
  httpsUrlSchema,
  originAllowed,
  publicFields,
  validateSubmission,
  type FormField,
} from './forms.js';

const DATE_FIELD = '11111111-1111-4111-8111-111111111111';
const BOOL_FIELD = '22222222-2222-4222-8222-222222222222';
const NUM_FIELD = '33333333-3333-4333-8333-333333333333';
const custom = [
  { id: DATE_FIELD, label: 'Birthday', type: 'date' as const },
  { id: BOOL_FIELD, label: 'Wants offers', type: 'boolean' as const },
  { id: NUM_FIELD, label: 'Team size', type: 'number' as const },
];

const base = {
  name: 'Sign-up',
  kind: 'embedded' as const,
  fields: [{ key: 'email' as const, label: 'Email' }],
  content: {},
};

describe('formInputSchema', () => {
  it('fills in defaults and always makes the email field required', () => {
    const form = formInputSchema.parse({
      ...base,
      fields: [{ key: 'email', label: 'Email', required: false }],
    });
    expect(form.fields[0]!.required).toBe(true);
    expect(form.content.buttonLabel).toBe('Subscribe');
    expect(form.style.accent).toBe('#4f46e5');
    expect(form.popup.frequencyDays).toBe(30);
    expect(form.allowedDomains).toEqual([]);
  });

  it('needs exactly one email field and no repeated fields', () => {
    const none = formInputSchema.safeParse({
      ...base,
      fields: [{ key: 'first_name', label: 'Name' }],
    });
    expect(none.success).toBe(false);
    const twice = formInputSchema.safeParse({
      ...base,
      fields: [
        { key: 'email', label: 'Email' },
        { key: 'first_name', label: 'A' },
        { key: 'first_name', label: 'B' },
      ],
    });
    expect(twice.success).toBe(false);
  });

  it('needs an address when the form redirects', () => {
    expect(
      formInputSchema.safeParse({ ...base, content: { afterSubmit: 'redirect' } }).success,
    ).toBe(false);
    expect(
      formInputSchema.safeParse({
        ...base,
        content: { afterSubmit: 'redirect', redirectUrl: 'https://example.com/thanks' },
      }).success,
    ).toBe(true);
  });

  it('keeps line breaks in paragraphs but refuses other control characters', () => {
    const ok = formInputSchema.parse({ ...base, content: { intro: 'One\r\nTwo' } });
    expect(ok.content.intro).toBe('One\nTwo');
    expect(formInputSchema.safeParse({ ...base, content: { intro: 'Bad\u0007' } }).success).toBe(
      false,
    );
    expect(
      formInputSchema.safeParse({ ...base, content: { heading: 'Line\nbreak' } }).success,
    ).toBe(false);
  });

  it('accepts only hex colours', () => {
    expect(
      formInputSchema.safeParse({ ...base, style: { accent: 'red;background:url(x)' } }).success,
    ).toBe(false);
  });

  it('builds a valid form from every template', () => {
    for (const t of FORM_TEMPLATES) {
      const parsed = formInputSchema.safeParse({ name: t.name, ...t.build() });
      expect(parsed.success, t.key).toBe(true);
    }
  });
});

describe('httpsUrlSchema and formDomainSchema', () => {
  it('accepts https addresses only', () => {
    expect(httpsUrlSchema.safeParse('https://example.com/a?b=1').success).toBe(true);
    for (const bad of [
      'http://example.com',
      'javascript:alert(1)',
      'data:text/html,x',
      'https://user:pw@example.com',
      'https://localhost',
      'example.com',
    ]) {
      expect(httpsUrlSchema.safeParse(bad).success, bad).toBe(false);
    }
  });

  it('accepts domains and subdomain wildcards', () => {
    expect(formDomainSchema.parse('Shop.Example.COM')).toBe('shop.example.com');
    expect(formDomainSchema.safeParse('*.example.com').success).toBe(true);
    for (const bad of ['https://example.com', 'example', '*.com', 'exa mple.com', '*']) {
      expect(formDomainSchema.safeParse(bad).success, bad).toBe(false);
    }
  });
});

describe('originAllowed', () => {
  it('allows every site when no domain is listed', () => {
    expect(originAllowed('https://anything.test', [])).toBe(true);
  });

  it('matches exact domains and wildcard subdomains', () => {
    const list = ['example.com', '*.shop.test'];
    expect(originAllowed('https://example.com', list)).toBe(true);
    expect(originAllowed('http://example.com:8080', list)).toBe(true);
    expect(originAllowed('https://www.example.com', list)).toBe(false);
    expect(originAllowed('https://a.shop.test', list)).toBe(true);
    expect(originAllowed('https://shop.test', list)).toBe(false);
    expect(originAllowed('https://evilshop.test', list)).toBe(false);
    expect(originAllowed('https://example.com.evil.test', list)).toBe(false);
    expect(originAllowed('null', list)).toBe(false);
  });
});

describe('publicFields', () => {
  it('names custom fields by id, leaves out deleted ones, and never requires a checkbox', () => {
    const fields: FormField[] = [
      { key: 'email', label: 'Email', placeholder: '', required: true },
      { key: BOOL_FIELD, label: 'Offers?', placeholder: '', required: true },
      {
        key: '44444444-4444-4444-8444-444444444444',
        label: 'Gone',
        placeholder: '',
        required: true,
      },
      { key: DATE_FIELD, label: 'Birthday', placeholder: '', required: false },
    ];
    expect(publicFields(fields, custom)).toEqual([
      { name: 'email', label: 'Email', placeholder: '', required: true, type: 'email' },
      {
        name: `f_${BOOL_FIELD}`,
        label: 'Offers?',
        placeholder: '',
        required: false,
        type: 'checkbox',
      },
      {
        name: `f_${DATE_FIELD}`,
        label: 'Birthday',
        placeholder: '',
        required: false,
        type: 'date',
      },
    ]);
  });
});

describe('validateSubmission', () => {
  const fields: FormField[] = [
    { key: 'email', label: 'Email', placeholder: '', required: true },
    { key: 'first_name', label: 'First name', placeholder: '', required: true },
    { key: 'last_name', label: 'Last name', placeholder: '', required: false },
    { key: DATE_FIELD, label: 'Birthday', placeholder: '', required: false },
    { key: BOOL_FIELD, label: 'Offers', placeholder: '', required: false },
    { key: NUM_FIELD, label: 'Team size', placeholder: '', required: true },
  ];

  it('normalises values with the contact rules', () => {
    const r = validateSubmission(fields, custom, {
      email: '  Ada@Example.COM ',
      first_name: ' Ada ',
      [`f_${DATE_FIELD}`]: '1990-12-10',
      [`f_${BOOL_FIELD}`]: 'on',
      [`f_${NUM_FIELD}`]: '12',
      unknown: 'ignored',
    });
    expect(r).toEqual({
      ok: true,
      email: 'ada@example.com',
      firstName: 'Ada',
      lastName: null,
      attributes: { [DATE_FIELD]: '1990-12-10', [BOOL_FIELD]: true, [NUM_FIELD]: 12 },
    });
  });

  it('reads an unticked checkbox as no', () => {
    const r = validateSubmission(fields, custom, {
      email: 'a@example.com',
      first_name: 'A',
      [`f_${NUM_FIELD}`]: 3,
    });
    expect(r.ok && r.attributes[BOOL_FIELD]).toBe(false);
  });

  it('reports every problem by input name', () => {
    const r = validateSubmission(fields, custom, {
      email: 'not-an-email',
      first_name: 'x\u0000',
      [`f_${DATE_FIELD}`]: '0000-01-01',
      [`f_${NUM_FIELD}`]: '1,000',
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(Object.keys(r.fieldErrors).sort()).toEqual(
        ['email', 'first_name', `f_${DATE_FIELD}`, `f_${NUM_FIELD}`].sort(),
      );
    }
  });

  it('refuses a missing required value and objects passed as values', () => {
    const r = validateSubmission(fields, custom, {
      email: { $ne: '' },
      first_name: '',
      [`f_${NUM_FIELD}`]: '',
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.fieldErrors)).toContain('email');
  });
});

describe('field types', () => {
  const TEXT_FIELD = '55555555-5555-4555-8555-555555555555';
  const defs = [...custom, { id: TEXT_FIELD, label: 'Text', type: 'text' as const }];
  const email: FormField = { key: 'email', label: 'Email', placeholder: '', required: true };
  const ask = (key: string, extra: Partial<FormField>): FormField[] => [
    email,
    { key, label: 'Question', placeholder: '', required: false, ...extra },
  ];
  const answer = (key: string, extra: Partial<FormField>, value: unknown) => {
    const r = validateSubmission(ask(key, extra), defs, {
      email: 'a@example.com',
      [`f_${key}`]: value,
    });
    return r.ok ? { value: r.attributes[key] } : { error: r.fieldErrors[`f_${key}`]?.[0] };
  };
  const options = ['Red', 'Green', 'Blue'];

  it('needs usable choices', () => {
    const ok = (input: string, list?: string[]) =>
      formInputSchema.safeParse({
        ...base,
        fields: [...base.fields, { key: TEXT_FIELD, label: 'Colour', input, options: list }],
      }).success;
    expect(ok('select', options)).toBe(true);
    expect(ok('checkboxes', ['Only one'])).toBe(true);
    expect(ok('text')).toBe(true);
    expect(ok('select')).toBe(false);
    expect(ok('radio', ['Only one'])).toBe(false);
    expect(ok('radio', ['Same', 'Same'])).toBe(false);
    expect(ok('radio', ['A', ' '])).toBe(false);
    expect(
      ok(
        'checkboxes',
        Array.from({ length: 10 }, (_, i) => `${i}`.repeat(60)),
      ),
    ).toBe(false);
    expect(ok('file')).toBe(false);
  });

  it('gives visitors the input and its choices', () => {
    const shown = (key: string, extra: Partial<FormField>) =>
      publicFields(ask(key, extra), defs)[1];
    expect(shown(TEXT_FIELD, { input: 'phone' })).toMatchObject({ type: 'tel' });
    expect(shown(TEXT_FIELD, { input: 'select', options })).toMatchObject({
      type: 'select',
      options,
    });
    expect(shown(NUM_FIELD, { input: 'rating' })?.options).toHaveLength(5);
    expect(shown(BOOL_FIELD, { input: 'yes_no', required: true })).toMatchObject({
      type: 'radio',
      options: ['Yes', 'No'],
      required: true,
    });
    expect(shown(BOOL_FIELD, { input: 'agreement' })).toMatchObject({
      type: 'checkbox',
      required: true,
    });
    // An input that cannot hold the field's type falls back to the plain one.
    expect(shown(DATE_FIELD, { input: 'rating' })).toMatchObject({ type: 'date' });
  });

  it('stores only choices the form offers, in the form’s order', () => {
    expect(answer(TEXT_FIELD, { input: 'select', options }, 'Red')).toEqual({ value: 'Red' });
    expect(answer(TEXT_FIELD, { input: 'radio', options }, 'Pink').error).toBeTruthy();
    const many = { input: 'checkboxes' as const, options };
    expect(answer(TEXT_FIELD, many, ['Blue', 'Red', 'Blue'])).toEqual({ value: 'Red, Blue' });
    expect(answer(TEXT_FIELD, many, 'Green')).toEqual({ value: 'Green' });
    expect(answer(TEXT_FIELD, many, ['Red', 'Pink']).error).toBeTruthy();
    expect(answer(TEXT_FIELD, many, [])).toEqual({ value: undefined });
    expect(answer(TEXT_FIELD, { ...many, required: true }, []).error).toBe('Choose an answer');
  });

  it('checks phone numbers, addresses, ratings and agreements', () => {
    expect(answer(TEXT_FIELD, { input: 'phone' }, '+27 (82) 123-4567').value).toBeTruthy();
    expect(answer(TEXT_FIELD, { input: 'phone' }, 'call me').error).toBeTruthy();
    expect(answer(TEXT_FIELD, { input: 'phone' }, '(----)').error).toBeTruthy();
    expect(answer(TEXT_FIELD, { input: 'url' }, 'example.com/a').value).toBe(
      'https://example.com/a',
    );
    expect(answer(TEXT_FIELD, { input: 'url' }, 'javascript:alert(1)').error).toBeTruthy();
    expect(answer(TEXT_FIELD, { input: 'textarea' }, 'One\r\n\r\nTwo').value).toBe('One Two');
    expect(answer(NUM_FIELD, { input: 'rating' }, '4').value).toBe(4);
    expect(answer(NUM_FIELD, { input: 'rating' }, '6').error).toBeTruthy();
    expect(answer(BOOL_FIELD, { input: 'yes_no' }, 'No').value).toBe(false);
    // Unanswered is not "no".
    expect(answer(BOOL_FIELD, { input: 'yes_no' }, '')).toEqual({ value: undefined });
    expect(answer(BOOL_FIELD, { input: 'agreement' }, false).error).toBeTruthy();
    expect(answer(BOOL_FIELD, { input: 'agreement' }, true).value).toBe(true);
  });
});
