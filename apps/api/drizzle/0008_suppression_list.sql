CREATE TYPE "public"."suppression_reason" AS ENUM('unsubscribed', 'suppressed', 'bounced');--> statement-breakpoint
CREATE TABLE "suppressed_addresses" (
	"organisation_id" uuid NOT NULL,
	"email_hash" text NOT NULL,
	"reason" "suppression_reason" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "suppressed_addresses_pkey" PRIMARY KEY("organisation_id","email_hash")
);
--> statement-breakpoint
DROP INDEX "contacts_email_trgm_idx";--> statement-breakpoint
DROP INDEX "contacts_name_trgm_idx";--> statement-breakpoint
ALTER TABLE "suppressed_addresses" ADD CONSTRAINT "suppressed_addresses_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- The trigram indexes from 0006 were never used: LIKE is not leakproof, so the planner
-- will not use it as an index condition under FORCE RLS (AUD-047). Nothing else needs pg_trgm.
DROP EXTENSION IF EXISTS pg_trgm;
--> statement-breakpoint
ALTER TABLE "suppressed_addresses" ADD CONSTRAINT "suppressed_addresses_hash_format_check" CHECK ("email_hash" ~ '^[0-9a-f]{64}$');
--> statement-breakpoint
-- Organisation suppression list: tenant-owned; the app role may read and add, never remove.
ALTER TABLE suppressed_addresses ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE suppressed_addresses FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY suppressed_addresses_select ON suppressed_addresses FOR SELECT
  USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY suppressed_addresses_insert ON suppressed_addresses FOR INSERT
  WITH CHECK (organisation_id = app_current_org_id());
