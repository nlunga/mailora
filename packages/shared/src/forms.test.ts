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
