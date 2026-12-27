-- Slice 11b (ADR-0022): the image library. Files are in the configured store
-- (disk volume or S3-compatible bucket); a row per image here. Deleting a row
-- by any path (the library, an organisation's deletion) queues its file in
-- storage_deletions for the worker, which the application role cannot touch
-- except through the functions below.
CREATE TABLE "images" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organisation_id" uuid NOT NULL,
	"storage_key" text NOT NULL,
	"name" text NOT NULL,
	"alt" text DEFAULT '' NOT NULL,
	"content_type" text NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"bytes" bigint NOT NULL,
	"sha256" text NOT NULL,
	"source" text NOT NULL,
	"source_url" text,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "images_name_length" CHECK (char_length("images"."name") between 1 and 120),
	CONSTRAINT "images_alt_length" CHECK (char_length("images"."alt") <= 300),
	CONSTRAINT "images_content_type" CHECK ("images"."content_type" in ('image/jpeg', 'image/png', 'image/gif')),
	CONSTRAINT "images_source" CHECK ("images"."source" in ('upload', 'import')),
	CONSTRAINT "images_dimensions" CHECK ("images"."width" > 0 and "images"."height" > 0),
	CONSTRAINT "images_bytes" CHECK ("images"."bytes" > 0),
	CONSTRAINT "images_storage_key_shape" CHECK ("images"."storage_key" ~ '^[a-z0-9]{2}/[A-Za-z0-9]{32}[.](jpg|png|gif)$')
);
--> statement-breakpoint
CREATE TABLE "storage_deletions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "storage_deletions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"storage_key" text NOT NULL,
	"queued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text
);
--> statement-breakpoint
ALTER TABLE "images" ADD CONSTRAINT "images_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "images" ADD CONSTRAINT "images_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "images_storage_key_key" ON "images" USING btree ("storage_key");--> statement-breakpoint
CREATE UNIQUE INDEX "images_org_id_key" ON "images" USING btree ("organisation_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "images_org_sha256_key" ON "images" USING btree ("organisation_id","sha256");--> statement-breakpoint
CREATE INDEX "images_org_created_idx" ON "images" USING btree ("organisation_id","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);;--> statement-breakpoint
ALTER TABLE images ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE images FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY images_select ON images FOR SELECT USING (organisation_id = app_current_org_id());--> statement-breakpoint
CREATE POLICY images_insert ON images FOR INSERT WITH CHECK (organisation_id = app_current_org_id());--> statement-breakpoint
CREATE POLICY images_update ON images FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());--> statement-breakpoint
CREATE POLICY images_delete ON images FOR DELETE USING (organisation_id = app_current_org_id());--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    -- Only the name and alt text change after upload; the file's facts never do.
    REVOKE ALL ON images FROM mailora_app;
    GRANT SELECT, INSERT, DELETE ON images TO mailora_app;
    GRANT UPDATE (name, alt, updated_at) ON images TO mailora_app;
    REVOKE ALL ON storage_deletions FROM mailora_app;
  END IF;
END
$$;
--> statement-breakpoint
CREATE FUNCTION images_queue_file_deletion()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  INSERT INTO storage_deletions (storage_key) SELECT storage_key FROM old_rows;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER images_queue_file_deletion AFTER DELETE ON images
  REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT EXECUTE FUNCTION images_queue_file_deletion();--> statement-breakpoint
-- The worker takes due deletions with a 10-minute lease (a crashed run's
-- deletions come back), and reports each done or failed.
CREATE FUNCTION app_storage_deletions_take(p_limit integer)
RETURNS TABLE (id bigint, storage_key text)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  UPDATE storage_deletions d
  SET attempts = d.attempts + 1, next_attempt_at = now() + interval '10 minutes'
  WHERE d.id IN (
    SELECT s.id FROM storage_deletions s
    WHERE s.next_attempt_at <= now()
    ORDER BY s.id
    LIMIT least(greatest(p_limit, 1), 1000)
    FOR UPDATE SKIP LOCKED
  )
  RETURNING d.id, d.storage_key;
$$;
--> statement-breakpoint
CREATE FUNCTION app_storage_deletion_done(p_ids bigint[])
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  DELETE FROM storage_deletions WHERE id = ANY (p_ids);
$$;
--> statement-breakpoint
-- A failed deletion is retried with backoff (up to a day apart), and kept
-- (with its error) for an operator after 20 tries.
CREATE FUNCTION app_storage_deletion_failed(p_id bigint, p_error text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  UPDATE storage_deletions
  SET last_error = left(p_error, 500),
      next_attempt_at = CASE WHEN attempts >= 20 THEN 'infinity'::timestamptz
                             ELSE now() + least(interval '1 day', interval '1 minute' * power(2, attempts)) END
  WHERE id = p_id;
$$;
--> statement-breakpoint
DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'images_queue_file_deletion()',
    'app_storage_deletions_take(integer)',
    'app_storage_deletion_done(bigint[])',
    'app_storage_deletion_failed(bigint, text)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    GRANT EXECUTE ON FUNCTION app_storage_deletions_take(integer) TO mailora_app;
    GRANT EXECUTE ON FUNCTION app_storage_deletion_done(bigint[]) TO mailora_app;
    GRANT EXECUTE ON FUNCTION app_storage_deletion_failed(bigint, text) TO mailora_app;
  END IF;
END
$$;
--> statement-breakpoint
-- The image storage limit on every plan (an administrator can change it).
UPDATE plans SET limits = limits || jsonb_build_object('imageStorageMb',
  CASE key
    WHEN 'free' THEN to_jsonb(100)
    WHEN 'starter' THEN to_jsonb(1000)
    WHEN 'professional' THEN to_jsonb(5000)
    WHEN 'business' THEN to_jsonb(20000)
    WHEN 'enterprise' THEN 'null'::jsonb
    ELSE to_jsonb(1000)
  END)
WHERE NOT limits ? 'imageStorageMb';
