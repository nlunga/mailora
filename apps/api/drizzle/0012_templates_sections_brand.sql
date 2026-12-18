CREATE TABLE "brand_kits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organisation_id" uuid NOT NULL,
	"name" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"kit" jsonb NOT NULL,
	"created_by_user_id" uuid,
	"updated_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "brand_kits_name_length" CHECK (char_length("brand_kits"."name") between 1 and 60),
	CONSTRAINT "brand_kits_kit_object" CHECK (jsonb_typeof("brand_kits"."kit") = 'object')
);
--> statement-breakpoint
CREATE TABLE "email_design_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organisation_id" uuid NOT NULL,
	"design_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"label" text,
	"revision" integer NOT NULL,
	"document" jsonb NOT NULL,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_design_versions_kind" CHECK ("email_design_versions"."kind" in ('auto', 'named', 'restore')),
	CONSTRAINT "email_design_versions_label" CHECK (("email_design_versions"."kind" = 'named') = ("email_design_versions"."label" is not null) and char_length(coalesce("email_design_versions"."label", 'x')) between 1 and 80),
	CONSTRAINT "email_design_versions_document_object" CHECK (jsonb_typeof("email_design_versions"."document") = 'object')
);
--> statement-breakpoint
CREATE TABLE "email_section_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organisation_id" uuid NOT NULL,
	"section_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"row" jsonb NOT NULL,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_section_versions_row_object" CHECK (jsonb_typeof("email_section_versions"."row") = 'object')
);
--> statement-breakpoint
CREATE TABLE "email_sections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organisation_id" uuid NOT NULL,
	"name" text NOT NULL,
	"category" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by_user_id" uuid,
	"updated_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_sections_name_length" CHECK (char_length("email_sections"."name") between 1 and 60),
	CONSTRAINT "email_sections_version_positive" CHECK ("email_sections"."version" >= 1),
	CONSTRAINT "email_sections_category" CHECK ("email_sections"."category" in ('header', 'footer', 'navigation', 'product', 'promotion', 'cta', 'testimonial', 'layout', 'other'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "email_sections_org_id_key" ON "email_sections" USING btree ("organisation_id","id");--> statement-breakpoint
DROP INDEX "email_designs_org_updated_idx";--> statement-breakpoint
ALTER TABLE "email_designs" ADD COLUMN "kind" text DEFAULT 'design' NOT NULL;--> statement-breakpoint
ALTER TABLE "email_designs" ADD COLUMN "category" text;--> statement-breakpoint
ALTER TABLE "email_designs" ADD COLUMN "description" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "brand_kits" ADD CONSTRAINT "brand_kits_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_kits" ADD CONSTRAINT "brand_kits_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_kits" ADD CONSTRAINT "brand_kits_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_design_versions" ADD CONSTRAINT "email_design_versions_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_design_versions" ADD CONSTRAINT "email_design_versions_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_design_versions" ADD CONSTRAINT "email_design_versions_design_fk" FOREIGN KEY ("organisation_id","design_id") REFERENCES "public"."email_designs"("organisation_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_section_versions" ADD CONSTRAINT "email_section_versions_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_section_versions" ADD CONSTRAINT "email_section_versions_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_section_versions" ADD CONSTRAINT "email_section_versions_section_fk" FOREIGN KEY ("organisation_id","section_id") REFERENCES "public"."email_sections"("organisation_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_sections" ADD CONSTRAINT "email_sections_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_sections" ADD CONSTRAINT "email_sections_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_sections" ADD CONSTRAINT "email_sections_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "brand_kits_org_idx" ON "brand_kits" USING btree ("organisation_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "brand_kits_one_default" ON "brand_kits" USING btree ("organisation_id") WHERE "brand_kits"."is_default";--> statement-breakpoint
CREATE INDEX "email_design_versions_design_idx" ON "email_design_versions" USING btree ("organisation_id","design_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "email_section_versions_section_version_key" ON "email_section_versions" USING btree ("section_id","version");--> statement-breakpoint
CREATE INDEX "email_sections_org_name_idx" ON "email_sections" USING btree ("organisation_id","name");--> statement-breakpoint
CREATE INDEX "email_designs_org_updated_idx" ON "email_designs" USING btree ("organisation_id","kind","updated_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "email_designs" ADD CONSTRAINT "email_designs_kind" CHECK ("email_designs"."kind" in ('design', 'template'));--> statement-breakpoint
ALTER TABLE "email_designs" ADD CONSTRAINT "email_designs_category" CHECK ("email_designs"."category" is null or ("email_designs"."kind" = 'template' and "email_designs"."category" in ('newsletter', 'announcement', 'promotion', 'product_launch', 'welcome', 'event', 'ecommerce', 'abandoned_cart', 'transactional', 'seasonal')));--> statement-breakpoint
ALTER TABLE "email_designs" ADD CONSTRAINT "email_designs_description_length" CHECK (char_length("email_designs"."description") <= 300);
--> statement-breakpoint
-- Row-level security (ADR-0003). Version tables have no UPDATE policy: snapshots are immutable.
ALTER TABLE email_design_versions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE email_design_versions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY email_design_versions_select ON email_design_versions FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY email_design_versions_insert ON email_design_versions FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY email_design_versions_delete ON email_design_versions FOR DELETE USING (organisation_id = app_current_org_id());
--> statement-breakpoint
ALTER TABLE email_sections ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE email_sections FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY email_sections_select ON email_sections FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY email_sections_insert ON email_sections FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY email_sections_update ON email_sections FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY email_sections_delete ON email_sections FOR DELETE USING (organisation_id = app_current_org_id());
--> statement-breakpoint
ALTER TABLE email_section_versions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE email_section_versions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY email_section_versions_select ON email_section_versions FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY email_section_versions_insert ON email_section_versions FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY email_section_versions_delete ON email_section_versions FOR DELETE USING (organisation_id = app_current_org_id());
--> statement-breakpoint
ALTER TABLE brand_kits ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE brand_kits FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY brand_kits_select ON brand_kits FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY brand_kits_insert ON brand_kits FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY brand_kits_update ON brand_kits FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY brand_kits_delete ON brand_kits FOR DELETE USING (organisation_id = app_current_org_id());
