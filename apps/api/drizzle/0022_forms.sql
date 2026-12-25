CREATE TABLE "form_confirmations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organisation_id" uuid NOT NULL,
	"form_id" uuid,
	"contact_id" uuid NOT NULL,
	"audience_id" uuid NOT NULL,
	"form_name" text NOT NULL,
	"consent_text" text NOT NULL,
	"token_hash" text,
	"sent_at" timestamp with time zone,
	"confirmed_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "form_daily_stats" (
	"organisation_id" uuid NOT NULL,
	"form_id" uuid NOT NULL,
	"day" date NOT NULL,
	"views" integer DEFAULT 0 NOT NULL,
	"submissions" integer DEFAULT 0 NOT NULL,
	"new_contacts" integer DEFAULT 0 NOT NULL,
	"confirmations" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "form_daily_stats_form_id_day_pk" PRIMARY KEY("form_id","day")
);
--> statement-breakpoint
CREATE TABLE "forms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organisation_id" uuid NOT NULL,
	"public_id" text NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"audience_id" uuid,
	"tag_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"fields" jsonb NOT NULL,
	"content" jsonb NOT NULL,
	"style" jsonb NOT NULL,
	"popup" jsonb NOT NULL,
	"allowed_domains" text[] DEFAULT '{}'::text[] NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"published_at" timestamp with time zone,
	"created_by_user_id" uuid,
	"updated_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "forms_name_length" CHECK (char_length("forms"."name") between 1 and 120),
	CONSTRAINT "forms_kind" CHECK ("forms"."kind" in ('embedded', 'popup', 'landing')),
	CONSTRAINT "forms_status" CHECK ("forms"."status" in ('draft', 'published')),
	CONSTRAINT "forms_public_id_format" CHECK ("forms"."public_id" ~ '^[A-Za-z0-9]{16}$')
);
--> statement-breakpoint
CREATE UNIQUE INDEX "forms_org_id_key" ON "forms" USING btree ("organisation_id","id");--> statement-breakpoint
ALTER TABLE "form_confirmations" ADD CONSTRAINT "form_confirmations_contact_fk" FOREIGN KEY ("organisation_id","contact_id") REFERENCES "public"."contacts"("organisation_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_confirmations" ADD CONSTRAINT "form_confirmations_audience_fk" FOREIGN KEY ("organisation_id","audience_id") REFERENCES "public"."audiences"("organisation_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_daily_stats" ADD CONSTRAINT "form_daily_stats_form_fk" FOREIGN KEY ("organisation_id","form_id") REFERENCES "public"."forms"("organisation_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forms" ADD CONSTRAINT "forms_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forms" ADD CONSTRAINT "forms_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forms" ADD CONSTRAINT "forms_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "form_confirmations_token_hash_key" ON "form_confirmations" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "form_confirmations_contact_idx" ON "form_confirmations" USING btree ("organisation_id","contact_id","audience_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "form_confirmations_expires_idx" ON "form_confirmations" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "form_daily_stats_org_day_idx" ON "form_daily_stats" USING btree ("organisation_id","day");--> statement-breakpoint
CREATE UNIQUE INDEX "forms_public_id_key" ON "forms" USING btree ("public_id");--> statement-breakpoint
CREATE INDEX "forms_org_updated_idx" ON "forms" USING btree ("organisation_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
-- Hand-written below (ADR-0014). Deleting an audience unpublishes nothing by
-- itself, but clears the form's audience; deleting a form keeps pending
-- confirmations (they carry the form's name and consent text).
ALTER TABLE "forms" ADD CONSTRAINT "forms_audience_fk" FOREIGN KEY ("organisation_id","audience_id") REFERENCES "public"."audiences"("organisation_id","id") ON DELETE SET NULL ("audience_id");
--> statement-breakpoint
ALTER TABLE "form_confirmations" ADD CONSTRAINT "form_confirmations_form_fk" FOREIGN KEY ("organisation_id","form_id") REFERENCES "public"."forms"("organisation_id","id") ON DELETE SET NULL ("form_id");
--> statement-breakpoint
ALTER TABLE forms ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE forms FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY forms_select ON forms FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY forms_insert ON forms FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY forms_update ON forms FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY forms_delete ON forms FOR DELETE USING (organisation_id = app_current_org_id());
--> statement-breakpoint
ALTER TABLE form_confirmations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE form_confirmations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY form_confirmations_select ON form_confirmations FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY form_confirmations_insert ON form_confirmations FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY form_confirmations_update ON form_confirmations FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY form_confirmations_delete ON form_confirmations FOR DELETE USING (organisation_id = app_current_org_id());
--> statement-breakpoint
ALTER TABLE form_daily_stats ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE form_daily_stats FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY form_daily_stats_select ON form_daily_stats FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY form_daily_stats_insert ON form_daily_stats FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY form_daily_stats_update ON form_daily_stats FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY form_daily_stats_delete ON form_daily_stats FOR DELETE USING (organisation_id = app_current_org_id());
--> statement-breakpoint
-- Public form endpoints know only the public id: this names the organisation,
-- for published forms only. Everything after runs in the tenant context.
CREATE FUNCTION app_public_form(p_public_id text)
RETURNS TABLE (organisation_id uuid, form_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT f.organisation_id, f.id
  FROM forms f
  WHERE f.public_id = p_public_id AND f.status = 'published'
$$;
--> statement-breakpoint
-- Confirmation links carry a random token; only its SHA-256 hash is stored.
CREATE FUNCTION app_form_confirmation_by_token(p_token_hash text)
RETURNS TABLE (organisation_id uuid, confirmation_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT c.organisation_id, c.id
  FROM form_confirmations c
  WHERE c.token_hash = p_token_hash
$$;
--> statement-breakpoint
-- Hourly cleanup: confirmations expired a day ago or confirmed a day ago.
CREATE FUNCTION app_purge_old_form_confirmations(p_batch integer)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  deleted integer;
BEGIN
  DELETE FROM form_confirmations
  WHERE id IN (
    SELECT id FROM form_confirmations
    WHERE expires_at < now() - interval '1 day'
       OR confirmed_at < now() - interval '1 day'
    LIMIT least(greatest(p_batch, 1), 10000)
  );
  GET DIAGNOSTICS deleted = ROW_COUNT;
  RETURN deleted;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_public_form(text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_form_confirmation_by_token(text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_purge_old_form_confirmations(integer) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    GRANT EXECUTE ON FUNCTION app_public_form(text) TO mailora_app;
    GRANT EXECUTE ON FUNCTION app_form_confirmation_by_token(text) TO mailora_app;
    GRANT EXECUTE ON FUNCTION app_purge_old_form_confirmations(integer) TO mailora_app;
  END IF;
END
$$;
