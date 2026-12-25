/**
 * The public shape of contacts (ADR-0015), for API v1 responses and webhook
 * payloads: custom fields by key, tag names, subscriptions. No internal ids
 * other than the contact's own and the audiences'.
 */
import { sql } from 'drizzle-orm';
import type { ApiContact } from '@mailora/shared';
import type { Transaction } from '../../db/client.js';

const iso = (v: Date | string) => new Date(v).toISOString();

function pgUuidArray(ids: readonly string[]): string {
  return `{${ids.join(',')}}`;
}

export async function loadApiContacts(
  tx: Transaction,
  organisationId: string,
  ids: readonly string[],
): Promise<Map<string, ApiContact>> {
  const out = new Map<string, ApiContact>();
  if (ids.length === 0) return out;
  const list = pgUuidArray([...new Set(ids)]);
  const rows = (
    await tx.execute<{
      id: string;
      email: string;
      first_name: string | null;
      last_name: string | null;
      email_status: string;
      attributes: Record<string, unknown>;
      created_at: Date;
      updated_at: Date;
    }>(sql`
      select id, email, first_name, last_name, email_status, attributes, created_at, updated_at
      from contacts
      where organisation_id = ${organisationId} and id = any(${list}::uuid[])`)
  ).rows;
  if (rows.length === 0) return out;
  const keys = new Map(
    (
      await tx.execute<{ id: string; key: string }>(sql`
        select id, key from custom_fields where organisation_id = ${organisationId}`)
    ).rows.map((r) => [r.id, r.key]),
  );
  const tagRows = (
    await tx.execute<{ contact_id: string; name: string }>(sql`
      select ct.contact_id, t.name from contact_tags ct
      join tags t on t.organisation_id = ct.organisation_id and t.id = ct.tag_id
      where ct.organisation_id = ${organisationId} and ct.contact_id = any(${list}::uuid[])
      order by t.name`)
  ).rows;
  const subRows = (
    await tx.execute<{ contact_id: string; audience_id: string; name: string; status: string }>(sql`
      select m.contact_id, m.audience_id, a.name, m.status from audience_memberships m
      join audiences a on a.organisation_id = m.organisation_id and a.id = m.audience_id
      where m.organisation_id = ${organisationId} and m.contact_id = any(${list}::uuid[])
      order by a.name`)
  ).rows;
  for (const r of rows) {
    const fields: Record<string, unknown> = {};
    for (const [id, value] of Object.entries(r.attributes ?? {})) {
      const key = keys.get(id);
      if (key) fields[key] = value;
    }
    out.set(r.id, {
      id: r.id,
      email: r.email,
      firstName: r.first_name,
      lastName: r.last_name,
      emailStatus: r.email_status,
      fields,
      tags: [],
      subscriptions: [],
      createdAt: iso(r.created_at),
      updatedAt: iso(r.updated_at),
    });
  }
  for (const t of tagRows) out.get(t.contact_id)?.tags.push(t.name);
  for (const s of subRows) {
    out.get(s.contact_id)?.subscriptions.push({
      audienceId: s.audience_id,
      audienceName: s.name,
      status: s.status,
    });
  }
  return out;
}
