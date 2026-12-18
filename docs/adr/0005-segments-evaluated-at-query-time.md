# ADR-0005: Segments are filter definitions compiled to SQL at each use

- **Status:** Accepted, implemented (slice 8)
- **Date:** 2026-12-18

## Context

Segments select contacts by tags, audience status, custom fields, email status and dates. They
will drive campaign recipients (slice 12) and automations (slice 16). The target host is 2 vCPU /
2 GB RAM, contact data changes constantly (imports, unsubscribes, bounces), and a segment that
silently includes the wrong people is a consent and deliverability problem.

## Options considered

1. **Materialised membership** (`segment_contacts` table refreshed by a job): fast reads, but stale
   between refreshes, write-heavy on every contact change, and another large table per tenant.
2. **Arbitrary expression trees or user SQL**: maximum flexibility, but unbounded cost and a large
   attack surface.
3. **A bounded JSON definition compiled to one parameterised WHERE clause at each use.**

## Decision

Option 3.

- The definition is two levels deep (segment → groups → conditions, each "all" or "any"), with at
  most 5 groups, 10 conditions per group and 20 in total. It is validated by a shared Zod schema
  (a discriminated union on `kind`), so the API and the builder agree.
- Compilation (`apps/api/src/modules/segments/compile.ts`) emits only fixed SQL fragments. Every
  user value, including field, tag and audience ids, is a bound parameter. LIKE wildcards in
  values are escaped. Number and date comparisons check `jsonb_typeof` first and compare jsonb or
  ISO-date text, so no value is cast at query time.
- References are checked against current data before every evaluation. A condition naming a
  deleted audience, tag or field makes the segment unusable (400 `SEGMENT_INVALID`) rather than
  being dropped, because dropping a condition widens the segment.
- Segment queries run under a transaction-local `statement_timeout` of 10 s, or the connection's limit if that is lower. A cancelled query
  returns 503 `SEGMENT_TOO_SLOW`.
- Counts are not stored as truth. The last count is cached only for the list page, and is cleared
  when the definition changes.

## Consequences

- Segments are always current, and the schema gains one small table.
- Each use costs a query over the organisation's contacts. Measured on the dev host: count plus
  sample over 232,500 contacts in 54–168 ms. Substring conditions (`contains`) cannot use an index
  under forced RLS (AUD-047), so they scale linearly. That is acceptable at current limits and is
  re-measured on the target host.
- A campaign must evaluate its segment once at send time and freeze the recipients (slice 12).
  The segment itself is never a snapshot.
- New condition kinds need a schema member, a compiler case, a problems check if they reference
  data, and tests.
