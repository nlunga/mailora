import { describe, expect, it } from 'vitest';
import { loginSchema, organisationNameSchema, personNameSchema, registerSchema } from './auth.js';

const valid = {
  name: 'Ada Lovelace',
  email: '  Ada@Example.COM ',
  password: 'correct horse battery',
  organisationName: 'Analytical Engines',
};

describe('registerSchema', () => {
  it('normalises email to trimmed lower case', () => {
    expect(registerSchema.parse(valid).email).toBe('ada@example.com');
  });

  it('rejects short passwords', () => {
    const result = registerSchema.safeParse({ ...valid, password: 'short' });
    expect(result.success).toBe(false);
  });

  it('rejects invalid email addresses', () => {
    expect(registerSchema.safeParse({ ...valid, email: 'not-an-email' }).success).toBe(false);
  });

  it('rejects blank names after trimming', () => {
    expect(registerSchema.safeParse({ ...valid, name: '   ' }).success).toBe(false);
  });
});

describe('loginSchema', () => {
  it('accepts short passwords so old accounts are not locked out', () => {
    expect(loginSchema.safeParse({ email: 'a@b.co', password: 'x' }).success).toBe(true);
  });

  it('caps password length to bound hashing cost', () => {
    expect(loginSchema.safeParse({ email: 'a@b.co', password: 'x'.repeat(129) }).success).toBe(
      false,
    );
  });
});

describe('name schemas', () => {
  it('rejects line breaks and control characters (names go into email subjects)', () => {
    for (const bad of ['Acme\r\nBcc: x@evil.test', 'Tab\there', 'Null\u0000', 'Sep\u2028x']) {
      expect(personNameSchema.safeParse(bad).success).toBe(false);
      expect(organisationNameSchema.safeParse(bad).success).toBe(false);
    }
    expect(personNameSchema.safeParse('Zoë O’Brien-Smith').success).toBe(true);
    expect(organisationNameSchema.safeParse('Acme & Co. (UK)').success).toBe(true);
  });
});
