CREATE TABLE "data_exports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organisation_id" uuid NOT NULL,
	"requested_by" uuid NOT NULL,
	"kind" text NOT NULL,
	"params" jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"file_name" text NOT NULL,
	"storage_key" text,
	"row_count" integer,
	"byte_size" bigint,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	CONSTRAINT "data_exports_kind" CHECK ("data_exports"."kind" in ('contacts', 'campaign_activity', 'audit')),
	CONSTRAINT "data_exports_status" CHECK ("data_exports"."status" in ('queued', 'running', 'ready', 'failed', 'expired')),
	CONSTRAINT "data_exports_storage_key_shape" CHECK ("data_exports"."storage_key" ~ '^[a-z0-9]{2}/[A-Za-z0-9]{32}[.]csv$'),
	CONSTRAINT "data_exports_file_name" CHECK ("data_exports"."file_name" ~ '^[a-z0-9-]{1,100}[.]csv$'),
	CONSTRAINT "data_exports_ready_has_file" CHECK (("data_exports"."status" = 'ready') = ("data_exports"."storage_key" is not null and "data_exports"."expires_at" is not null)),
	CONSTRAINT "data_exports_error_length" CHECK (char_length("data_exports"."error") <= 300)
);
--> statement-breakpoint
ALTER TABLE "data_exports" ADD CONSTRAINT "data_exports_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_exports" ADD CONSTRAINT "data_exports_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "data_exports_requester_idx" ON "data_exports" USING btree ("organisation_id","requested_by","created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "data_exports_expiry_idx" ON "data_exports" USING btree ("expires_at") WHERE "data_exports"."status" = 'ready';--> statement-breakpoint
CREATE UNIQUE INDEX "data_exports_storage_key_key" ON "data_exports" USING btree ("storage_key");--> statement-breakpoint
-- Each export is its requester's alone: the organisation and the person must both match.
ALTER TABLE data_exports ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE data_exports FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY data_exports_select ON data_exports FOR SELECT
  USING (organisation_id = app_current_org_id() AND requested_by = app_current_user_id());--> statement-breakpoint
CREATE POLICY data_exports_insert ON data_exports FOR INSERT
  WITH CHECK (organisation_id = app_current_org_id() AND requested_by = app_current_user_id());--> statement-breakpoint
CREATE POLICY data_exports_update ON data_exports FOR UPDATE
  USING (organisation_id = app_current_org_id() AND requested_by = app_current_user_id())
  WITH CHECK (organisation_id = app_current_org_id() AND requested_by = app_current_user_id());--> statement-breakpoint
CREATE POLICY data_exports_delete ON data_exports FOR DELETE
  USING (organisation_id = app_current_org_id() AND requested_by = app_current_user_id());--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    -- What was asked for never changes; only the build's progress does.
    REVOKE ALL ON data_exports FROM mailora_app;
    GRANT SELECT, INSERT, DELETE ON data_exports TO mailora_app;
    GRANT UPDATE (status, params, storage_key, row_count, byte_size, error, started_at, finished_at, expires_at)
      ON data_exports TO mailora_app;
  END IF;
END
$$;
--> statement-breakpoint
-- Hourly: ready exports past their time become expired and give up their file
-- key, which the worker then deletes from the store; rows older than p_days
-- (finished, failed or expired) are removed; builds stuck for 2 hours fail.
CREATE FUNCTION app_expire_exports(p_limit integer)
RETURNS TABLE (id uuid, storage_key text)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH due AS (
    SELECT e.id, e.storage_key FROM data_exports e
    WHERE e.status = 'ready' AND e.expires_at <= now()
    ORDER BY e.expires_at
    LIMIT least(greatest(p_limit, 1), 1000)
    FOR UPDATE SKIP LOCKED
  )
  UPDATE data_exports d
  SET status = 'expired', storage_key = NULL, expires_at = NULL
  FROM due WHERE d.id = due.id
  RETURNING d.id, due.storage_key;
$$;
--> statement-breakpoint
CREATE FUNCTION app_purge_old_exports(p_days integer)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  n integer;
BEGIN
  -- A build lasts at most an hour (the job's expiry); one still running well
  -- after that was cut off by a crash. One waiting a day never got a worker.
  UPDATE data_exports
  SET status = 'failed', error = 'The export was stopped before it finished. Ask for it again.',
      finished_at = now(), params = params #- '{filters,search}'
  WHERE (status = 'running' AND started_at < now() - interval '75 minutes')
     OR (status = 'queued' AND created_at < now() - interval '1 day');
  DELETE FROM data_exports
  WHERE status IN ('failed', 'expired')
    AND created_at < now() - make_interval(days => greatest(p_days, 7));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_expire_exports(integer) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_purge_old_exports(integer) FROM PUBLIC;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    GRANT EXECUTE ON FUNCTION app_expire_exports(integer) TO mailora_app;
    GRANT EXECUTE ON FUNCTION app_purge_old_exports(integer) TO mailora_app;
  END IF;
END
$$;
