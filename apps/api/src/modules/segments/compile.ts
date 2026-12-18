import { and, not, or, sql, type SQL } from 'drizzle-orm';
import type { SegmentCondition, SegmentDefinition, SubscriberState } from '@mailora/shared';
import { contacts } from '../../db/schema/index.js';
import { escapeLike } from '../../lib/pagination.js';

/**
 * Compile a validated segment definition into one WHERE condition on
 * `contacts`. Every user value is a bound parameter: field ids, tag ids and
 * audience ids go in as values, never as identifiers, so a definition cannot
 * change the shape of the query.
 *
 * Callers must first check the definition with `segmentProblems` (deleted
 * references, operators that do not fit a field's type). The SQL here relies
 * on that: a field condition's operator decides how its value is compared.
 *
 * Semantics worth knowing:
 * - Text comparisons ignore case. "Not" operators (does not contain, is not,
 *   does not equal) also match contacts with no value.
 * - Number and date comparisons only match contacts that have a value of that
 *   type; values are validated on write, so nothing is cast at query time.
 * - Dates are calendar dates in UTC.
 */
export function compileSegment(organisationId: string, definition: SegmentDefinition): SQL {
  const groups = definition.groups.map((g) => {
    const parts = g.conditions.map((c) => compileCondition(organisationId, c));
    return combine(g.match, parts);
  });
  return combine(definition.match, groups);
}

function combine(match: 'all' | 'any', parts: SQL[]): SQL {
  // Validation guarantees at least one part; `and`/`or` add parentheses.
  return (match === 'all' ? and(...parts) : or(...parts)) ?? sql`false`;
}

function compileCondition(organisationId: string, c: SegmentCondition): SQL {
  switch (c.kind) {
    case 'email':
      return textMatch(sql`${contacts.email}`, c.op, c.value);
    case 'first_name':
      return textMatch(sql`${contacts.firstName}`, c.op, c.value);
    case 'last_name':
      return textMatch(sql`${contacts.lastName}`, c.op, c.value);
    case 'email_status':
      return c.op === 'is'
        ? sql`${contacts.emailStatus} = ${c.value}`
        : sql`${contacts.emailStatus} <> ${c.value}`;
    case 'tag': {
      const has = sql`exists (select 1 from contact_tags ct
        where ct.organisation_id = ${organisationId} and ct.contact_id = ${contacts.id}
          and ct.tag_id = ${c.tagId})`;
      return c.op === 'has' ? has : not(has);
    }
    case 'audience':
      return c.op === 'not_in'
        ? not(membership(organisationId, c.audienceId))
        : inAudience(organisationId, c.audienceId, c.state);
    case 'created':
      switch (c.op) {
        case 'before':
          return sql`${contacts.createdAt} < (${c.value}::date)::timestamp at time zone 'UTC'`;
        case 'after':
          return sql`${contacts.createdAt} >= ((${c.value}::date) + 1)::timestamp at time zone 'UTC'`;
        case 'in_last_days':
          return sql`${contacts.createdAt} >= now() - make_interval(days => ${c.value}::int)`;
        case 'not_in_last_days':
          return sql`${contacts.createdAt} < now() - make_interval(days => ${c.value}::int)`;
      }
      break;
    case 'field':
      return fieldMatch(c.fieldId, c.op, c.value);
  }
  throw new Error('unknown segment condition');
}

function membership(organisationId: string, audienceId: string, status?: string): SQL {
  return sql`exists (select 1 from audience_memberships am
    where am.organisation_id = ${organisationId} and am.contact_id = ${contacts.id}
      and am.audience_id = ${audienceId}
      ${status ? sql`and am.status = ${status}` : sql``})`;
}

/** The same effective-state rule as the contact list: address problems win. */
function inAudience(organisationId: string, audienceId: string, state: SubscriberState | 'any') {
  if (state === 'any') return membership(organisationId, audienceId);
  if (state === 'bounced' || state === 'suppressed') {
    return sql`(${contacts.emailStatus} = ${state} and ${membership(organisationId, audienceId)})`;
  }
  return sql`(${contacts.emailStatus} = 'active' and ${membership(organisationId, audienceId, state)})`;
}

function textMatch(expr: SQL, op: string, value: string | undefined): SQL {
  // Both sides are lower-cased by PostgreSQL, so they fold the same way
  // (JavaScript and the database disagree for characters such as İ).
  const v = value ?? '';
  const e = sql`lower(coalesce(${expr}, ''))`;
  switch (op) {
    case 'contains':
      return sql`${e} like lower(${`%${escapeLike(v)}%`})`;
    case 'not_contains':
      return sql`${e} not like lower(${`%${escapeLike(v)}%`})`;
    case 'equals':
      return sql`${e} = lower(${v})`;
    case 'not_equals':
      return sql`${e} <> lower(${v})`;
    case 'starts_with':
      return sql`${e} like lower(${`${escapeLike(v)}%`})`;
    case 'ends_with':
      return sql`${e} like lower(${`%${escapeLike(v)}`})`;
    case 'is_blank':
      return sql`btrim(${e}) = ''`;
    case 'is_not_blank':
      return sql`btrim(${e}) <> ''`;
  }
  throw new Error(`unknown text operator ${op}`);
}

function fieldMatch(fieldId: string, op: string, value: unknown): SQL {
  const json = sql`(${contacts.attributes} -> (${fieldId}::text))`;
  const text = sql`(${contacts.attributes} ->> (${fieldId}::text))`;
  const ofType = (t: string) => sql`jsonb_typeof(${json}) = ${t}`;
  switch (op) {
    case 'is_blank':
      return sql`coalesce(btrim(${text}), '') = ''`;
    case 'is_not_blank':
      return sql`coalesce(btrim(${text}), '') <> ''`;
    case 'is_true':
      return sql`${json} = 'true'::jsonb`;
    case 'is_false':
      return sql`${json} = 'false'::jsonb`;
  }
  if (typeof value === 'number') {
    // jsonb numbers compare numerically; the type check keeps strings and
    // booleans (which sort differently in jsonb) out of range comparisons.
    const v = sql`${JSON.stringify(value)}::jsonb`;
    switch (op) {
      case 'eq':
        return sql`(${ofType('number')} and ${json} = ${v})`;
      case 'neq':
        return sql`not coalesce(${ofType('number')} and ${json} = ${v}, false)`;
      case 'gt':
        return sql`(${ofType('number')} and ${json} > ${v})`;
      case 'gte':
        return sql`(${ofType('number')} and ${json} >= ${v})`;
      case 'lt':
        return sql`(${ofType('number')} and ${json} < ${v})`;
      case 'lte':
        return sql`(${ofType('number')} and ${json} <= ${v})`;
    }
  }
  if (typeof value === 'string' && (op === 'on' || op === 'before' || op === 'after')) {
    // Dates are stored as YYYY-MM-DD strings, which sort as dates.
    const cmp = op === 'on' ? sql`=` : op === 'before' ? sql`<` : sql`>`;
    return sql`(${ofType('string')} and ${text} ${cmp} ${value})`;
  }
  if (typeof value === 'string') return textMatch(text, op, value);
  throw new Error(`unknown field operator ${op}`);
}
