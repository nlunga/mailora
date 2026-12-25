/**
 * Forms (ADR-0014): row mapping, reference checks and public ids, shared by
 * the team's routes and the public endpoints.
 */
import { randomInt } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type {
  FormContent,
  FormDefinition,
  FormDetail,
  FormField,
  FormFieldDefinition,
  FormKind,
  FormPopup,
  FormStatus,
  FormStyle,
} from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import { tags } from '../../db/schema/index.js';
import { AppError } from '../../lib/errors.js';

export type FormRow = {
  id: string;
  organisation_id: string;
  public_id: string;
  name: string;
  kind: FormKind;
  status: FormStatus;
  audience_id: string | null;
  tag_ids: string[];
  fields: FormField[];
  content: FormContent;
  style: FormStyle;
  popup: FormPopup;
  allowed_domains: string[];
  revision: number;
  published_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
};

const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);

export function toDetail(row: FormRow): FormDetail {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    status: row.status,
    publicId: row.public_id,
    audienceId: row.audience_id,
    tagIds: row.tag_ids,
    fields: row.fields,
    content: row.content,
    style: row.style,
    popup: row.popup,
    allowedDomains: row.allowed_domains,
    revision: row.revision,
    createdAt: iso(row.created_at)!,
    updatedAt: iso(row.updated_at)!,
    publishedAt: iso(row.published_at),
  };
}

export async function loadForm(
  tx: Transaction,
  organisationId: string,
  id: string,
  { lock = false }: { lock?: boolean } = {},
): Promise<FormRow | null> {
  const rows = (
    await tx.execute<FormRow>(
      lock
        ? sql`select * from forms where organisation_id = ${organisationId} and id = ${id} for update`
        : sql`select * from forms where organisation_id = ${organisationId} and id = ${id}`,
    )
  ).rows;
  return rows[0] ?? null;
}

export async function customFieldDefinitions(
  tx: Transaction,
  organisationId: string,
): Promise<FormFieldDefinition[]> {
  return (
    await tx.execute<{ id: string; label: string; type: FormFieldDefinition['type'] }>(sql`
      select id, label, type from custom_fields where organisation_id = ${organisationId}`)
  ).rows;
}

/**
 * Every audience, tag and custom field a form names must belong to the
 * organisation. Refuses with field errors rather than silently dropping, so
 * the editor shows what is wrong.
 */
export async function checkReferences(
  tx: Transaction,
  organisationId: string,
  form: FormDefinition,
): Promise<void> {
  const errors: Record<string, string[]> = {};
  if (form.audienceId) {
    const found = (
      await tx.execute(sql`
        select 1 from audiences where organisation_id = ${organisationId} and id = ${form.audienceId}`)
    ).rows.length;
    if (!found) errors.audienceId = ['Audience not found'];
  }
  if (form.tagIds.length > 0) {
    const found = await tx
      .select({ id: tags.id })
      .from(tags)
      .where(and(eq(tags.organisationId, organisationId), inArray(tags.id, form.tagIds)));
    if (found.length !== form.tagIds.length) errors.tagIds = ['A chosen tag no longer exists'];
  }
  const customKeys = form.fields
    .map((f) => f.key)
    .filter((k) => k !== 'email' && k !== 'first_name' && k !== 'last_name');
  if (customKeys.length > 0) {
    const known = new Set((await customFieldDefinitions(tx, organisationId)).map((f) => f.id));
    if (customKeys.some((k) => !known.has(k))) errors.fields = ['A chosen field no longer exists'];
  }
  if (Object.keys(errors).length > 0) {
    throw new AppError(400, 'VALIDATION_FAILED', 'Check the highlighted settings.', errors);
  }
}

const BASE62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** 16 base62 characters (about 95 bits), from the CSPRNG without modulo bias. */
export function newPublicId(): string {
  let out = '';
  for (let i = 0; i < 16; i += 1) out += BASE62[randomInt(BASE62.length)];
  return out;
}
