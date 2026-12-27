-- AUD-338 (ADR-0021): contact search by prefix. Stored search columns, kept
-- by PostgreSQL, with pattern indexes: starts_with and text_pattern_ops are
-- leakproof, so under FORCE RLS they are index ranges; lower(), split_part()
-- and LIKE are not (AUD-047). One ALTER for the three columns, so contacts is
-- rewritten once; contacts is locked (ACCESS EXCLUSIVE) until the migration
-- commits, including the index builds (see the upgrade note in ADR-0021).
ALTER TABLE "contacts"
  ADD COLUMN "email_domain" text GENERATED ALWAYS AS (split_part(email, '@', 2)) STORED,
  ADD COLUMN "search_name" text GENERATED ALWAYS AS (lower(btrim(regexp_replace(coalesce(first_name, '') || ' ' || coalesce(last_name, ''), '[[:space:]]+', ' ', 'g')))) STORED,
  ADD COLUMN "search_last_name" text GENERATED ALWAYS AS (lower(btrim(regexp_replace(last_name, '[[:space:]]+', ' ', 'g')))) STORED;--> statement-breakpoint
CREATE INDEX "contacts_org_email_prefix_idx" ON "contacts" USING btree ("organisation_id","email" text_pattern_ops);--> statement-breakpoint
CREATE INDEX "contacts_org_domain_prefix_idx" ON "contacts" USING btree ("organisation_id","email_domain" text_pattern_ops);--> statement-breakpoint
CREATE INDEX "contacts_org_name_prefix_idx" ON "contacts" USING btree ("organisation_id","search_name" text_pattern_ops);--> statement-breakpoint
CREATE INDEX "contacts_org_last_name_prefix_idx" ON "contacts" USING btree ("organisation_id","search_last_name" text_pattern_ops);