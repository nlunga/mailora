CREATE TABLE "segments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organisation_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"definition" jsonb NOT NULL,
	"created_by_user_id" uuid,
	"last_count" integer,
	"last_counted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "segments_name_length" CHECK (char_length("segments"."name") between 1 and 80),
	CONSTRAINT "segments_definition_object" CHECK (jsonb_typeof("segments"."definition") = 'object'),
	CONSTRAINT "segments_last_count_nonnegative" CHECK ("segments"."last_count" is null or "segments"."last_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "segments" ADD CONSTRAINT "segments_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "segments" ADD CONSTRAINT "segments_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "segments_org_id_key" ON "segments" USING btree ("organisation_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "segments_org_name_key" ON "segments" USING btree ("organisation_id",lower("name"));--> statement-breakpoint
-- Row-level security (ADR-0003). Segments are tenant-owned and may be deleted.
ALTER TABLE segments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE segments FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY segments_select ON segments FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY segments_insert ON segments FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY segments_update ON segments FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY segments_delete ON segments FOR DELETE USING (organisation_id = app_current_org_id());
