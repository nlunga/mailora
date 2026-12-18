CREATE TABLE "email_designs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organisation_id" uuid NOT NULL,
	"name" text NOT NULL,
	"document" jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_by_user_id" uuid,
	"updated_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_designs_name_length" CHECK (char_length("email_designs"."name") between 1 and 80),
	CONSTRAINT "email_designs_document_object" CHECK (jsonb_typeof("email_designs"."document") = 'object'),
	CONSTRAINT "email_designs_revision_positive" CHECK ("email_designs"."revision" >= 1)
);
--> statement-breakpoint
ALTER TABLE "email_designs" ADD CONSTRAINT "email_designs_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_designs" ADD CONSTRAINT "email_designs_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_designs" ADD CONSTRAINT "email_designs_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "email_designs_org_id_key" ON "email_designs" USING btree ("organisation_id","id");--> statement-breakpoint
CREATE INDEX "email_designs_org_updated_idx" ON "email_designs" USING btree ("organisation_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
-- Row-level security (ADR-0003). Designs are tenant-owned and may be deleted.
ALTER TABLE email_designs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE email_designs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY email_designs_select ON email_designs FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY email_designs_insert ON email_designs FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY email_designs_update ON email_designs FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY email_designs_delete ON email_designs FOR DELETE USING (organisation_id = app_current_org_id());
