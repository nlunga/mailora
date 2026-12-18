CREATE TYPE "public"."import_row_outcome" AS ENUM('created', 'updated', 'unchanged', 'skipped', 'failed');--> statement-breakpoint
CREATE TYPE "public"."import_status" AS ENUM('uploading', 'uploaded', 'queued', 'processing', 'completed', 'failed', 'cancelled');--> statement-breakpoint
CREATE TABLE "contact_import_rows" (
	"organisation_id" uuid NOT NULL,
	"import_id" uuid NOT NULL,
	"row_number" integer NOT NULL,
	"values" jsonb NOT NULL,
	"outcome" "import_row_outcome",
	"error" text,
	"email_hash" text,
	CONSTRAINT "contact_import_rows_pkey" PRIMARY KEY("import_id","row_number")
);
--> statement-breakpoint
CREATE TABLE "contact_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organisation_id" uuid NOT NULL,
	"created_by_user_id" uuid,
	"status" "import_status" DEFAULT 'uploading' NOT NULL,
	"file_name" text NOT NULL,
	"headers" jsonb NOT NULL,
	"total_rows" integer NOT NULL,
	"options" jsonb,
	"processed_rows" integer DEFAULT 0 NOT NULL,
	"created_count" integer DEFAULT 0 NOT NULL,
	"updated_count" integer DEFAULT 0 NOT NULL,
	"unchanged_count" integer DEFAULT 0 NOT NULL,
	"skipped_count" integer DEFAULT 0 NOT NULL,
	"failed_count" integer DEFAULT 0 NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error_message" text,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	"rows_expire_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
-- The composite foreign key below needs this unique index to exist first.
CREATE UNIQUE INDEX "contact_imports_org_id_key" ON "contact_imports" USING btree ("organisation_id","id");--> statement-breakpoint
ALTER TABLE "contact_import_rows" ADD CONSTRAINT "contact_import_rows_import_fk" FOREIGN KEY ("organisation_id","import_id") REFERENCES "public"."contact_imports"("organisation_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_imports" ADD CONSTRAINT "contact_imports_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_imports" ADD CONSTRAINT "contact_imports_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "contact_imports_org_created_idx" ON "contact_imports" USING btree ("organisation_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "contact_import_rows_email_hash_idx" ON "contact_import_rows" USING btree ("import_id","email_hash") WHERE "contact_import_rows"."email_hash" is not null;--> statement-breakpoint
CREATE INDEX "contact_imports_rows_expire_idx" ON "contact_imports" USING btree ("rows_expire_at") WHERE "contact_imports"."rows_expire_at" is not null;--> statement-breakpoint
ALTER TABLE "contact_imports" ADD CONSTRAINT "contact_imports_counts_check" CHECK (
  total_rows >= 0 AND processed_rows >= 0 AND processed_rows <= total_rows
  AND created_count >= 0 AND updated_count >= 0 AND unchanged_count >= 0
  AND skipped_count >= 0 AND failed_count >= 0 AND attempts >= 0
);
--> statement-breakpoint
ALTER TABLE "contact_imports" ADD CONSTRAINT "contact_imports_file_name_check" CHECK (char_length(file_name) BETWEEN 1 AND 255);
--> statement-breakpoint
ALTER TABLE "contact_import_rows" ADD CONSTRAINT "contact_import_rows_row_number_check" CHECK (row_number >= 1);
--> statement-breakpoint
ALTER TABLE "contact_import_rows" ADD CONSTRAINT "contact_import_rows_email_hash_check" CHECK ("email_hash" IS NULL OR "email_hash" ~ '^[0-9a-f]{64}$');
--> statement-breakpoint
ALTER TABLE "contact_import_rows" ADD CONSTRAINT "contact_import_rows_values_check" CHECK (jsonb_typeof("values") = 'array');
--> statement-breakpoint
-- Tenant isolation (ADR-0003): both tables are organisation-owned.
ALTER TABLE contact_imports ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE contact_imports FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE contact_import_rows ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE contact_import_rows FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY contact_imports_select ON contact_imports FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY contact_imports_insert ON contact_imports FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY contact_imports_update ON contact_imports FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY contact_import_rows_select ON contact_import_rows FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY contact_import_rows_insert ON contact_import_rows FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY contact_import_rows_update ON contact_import_rows FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
-- No DELETE policies: the app role never deletes imports or rows itself. Expired
-- row data is removed only by the purge function below.

-- Hourly maintenance runs without an organisation context, so purging expired
-- import rows across organisations needs owner rights. SECURITY DEFINER, kept
-- minimal: it deletes only rows whose import has passed rows_expire_at, in one
-- bounded batch, then the empty records of uploads that were never started
-- (abandoned mid-upload, never mapped, or discarded).
-- It takes no table, column or organisation input.
CREATE FUNCTION app_purge_expired_import_rows(p_batch integer)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  deleted integer;
BEGIN
  DELETE FROM contact_import_rows r
  USING (
    SELECT r2.import_id, r2.row_number
    FROM contact_import_rows r2
    JOIN contact_imports i ON i.id = r2.import_id
    WHERE i.rows_expire_at <= now()
    LIMIT least(greatest(p_batch, 1), 10000)
  ) d
  WHERE r.import_id = d.import_id AND r.row_number = d.row_number;
  GET DIAGNOSTICS deleted = ROW_COUNT;

  DELETE FROM contact_imports i
  WHERE i.status IN ('uploading', 'uploaded', 'cancelled')
    AND i.started_at IS NULL
    AND i.rows_expire_at <= now()
    AND NOT EXISTS (SELECT 1 FROM contact_import_rows r WHERE r.import_id = i.id);

  RETURN deleted;
END
$$;
--> statement-breakpoint
-- Imports whose job died for good (retries used up, job lost) would otherwise
-- stay queued or processing forever, holding raw rows and an open-import slot.
-- Hourly maintenance marks those with no progress for p_hours as failed and
-- schedules their rows for purge. Same SECURITY DEFINER constraints as above:
-- no tenant input; it only touches stalled queued/processing imports.
CREATE FUNCTION app_fail_stalled_imports(p_hours integer)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  failed integer;
BEGIN
  UPDATE contact_imports
  SET status = 'failed',
      error_message = 'The import stopped making progress. Rows imported before that stay imported.',
      completed_at = now(),
      rows_expire_at = now() + interval '7 days'
  WHERE status IN ('queued', 'processing')
    AND last_activity_at <= now() - make_interval(hours => greatest(p_hours, 1));
  GET DIAGNOSTICS failed = ROW_COUNT;
  RETURN failed;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_fail_stalled_imports(integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_purge_expired_import_rows(integer) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    GRANT EXECUTE ON FUNCTION app_purge_expired_import_rows(integer) TO mailora_app;
    GRANT EXECUTE ON FUNCTION app_fail_stalled_imports(integer) TO mailora_app;
  END IF;
END
$$;
