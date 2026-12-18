import { describe, expect, it } from 'vitest';
import { effectiveState, isSendable } from '../contacts.js';
import {
  bulkContactActionSchema,
  contactCreateSchema,
  contactListQuerySchema,
  customFieldKeySchema,
} from './contacts.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('subscriber state', () => {
  it('lets an address problem outrank the audience subscription', () => {
    expect(effectiveState('active', 'subscribed')).toBe('subscribed');
    expect(effectiveState('suppressed', 'subscribed')).toBe('suppressed');
    expect(effectiveState('bounced', 'pending')).toBe('bounced');
  });

  it('only treats active, subscribed contacts as sendable', () => {
    expect(isSendable('active', 'subscribed')).toBe(true);
    expect(isSendable('active', 'pending')).toBe(false);
    expect(isSendable('active', 'unsubscribed')).toBe(false);
    expect(isSendable('suppressed', 'subscribed')).toBe(false);
    expect(isSendable('bounced', 'subscribed')).toBe(false);
  });
});

describe('contact schemas', () => {
  it('normalises email and trims names', () => {
    const out = contactCreateSchema.parse({ email: '  Ada@Example.COM ', firstName: '  Ada ' });
    expect(out.email).toBe('ada@example.com');
    expect(out.firstName).toBe('Ada');
  });

  it('only allows subscribed or pending when creating a subscription', () => {
    const r = contactCreateSchema.safeParse({
      email: 'a@example.com',
      subscriptions: [{ audienceId: id(1), status: 'unsubscribed' }],
    });
    expect(r.success).toBe(false);
  });

  it('restricts custom field keys to merge-tag-safe names', () => {
    expect(customFieldKeySchema.safeParse('company_name').success).toBe(true);
    for (const bad of ['Company', '1st', 'has space', 'a-b', 'x'.repeat(41), '']) {
      expect(customFieldKeySchema.safeParse(bad).success, bad).toBe(false);
    }
  });

  it('requires literal consent for bulk subscribe', () => {
    const base = { action: 'subscribe', audienceId: id(9), contactIds: [id(1)] };
    expect(bulkContactActionSchema.safeParse(base).success).toBe(false);
    expect(bulkContactActionSchema.safeParse({ ...base, consentAttested: false }).success).toBe(
      false,
    );
    expect(bulkContactActionSchema.safeParse({ ...base, consentAttested: true }).success).toBe(
      true,
    );
  });

  it('de-duplicates and caps bulk selections', () => {
    const out = bulkContactActionSchema.parse({
      action: 'suppress',
      contactIds: [id(1), id(1), id(2)],
    });
    expect(out.contactIds).toEqual([id(1), id(2)]);
    const many = Array.from({ length: 501 }, (_, i) => id(i));
    expect(
      bulkContactActionSchema.safeParse({ action: 'suppress', contactIds: many }).success,
    ).toBe(false);
    expect(bulkContactActionSchema.safeParse({ action: 'suppress', contactIds: [] }).success).toBe(
      false,
    );
  });

  it('coerces and bounds the page size', () => {
    expect(contactListQuerySchema.parse({}).limit).toBe(50);
    expect(contactListQuerySchema.parse({ limit: '10' }).limit).toBe(10);
    expect(contactListQuerySchema.safeParse({ limit: '1000' }).success).toBe(false);
  });
});
