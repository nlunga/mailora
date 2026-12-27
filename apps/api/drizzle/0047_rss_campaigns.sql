ALTER TABLE "campaigns" DROP CONSTRAINT "campaigns_kind";--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "rss" jsonb;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "rss_parent_id" uuid;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "rss_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "rss_next_check_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "rss_last_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "rss_last_error" text;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "rss_seen" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
CREATE INDEX "campaigns_rss_due_idx" ON "campaigns" USING btree ("rss_next_check_at") WHERE "campaigns"."kind" = 'rss' and "campaigns"."status" = 'sending';--> statement-breakpoint
CREATE INDEX "campaigns_org_rss_parent_idx" ON "campaigns" USING btree ("organisation_id","rss_parent_id") WHERE "campaigns"."rss_parent_id" is not null;--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_rss_seen" CHECK (cardinality("campaigns"."rss_seen") <= 500);--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_rss_error" CHECK ("campaigns"."rss_last_error" is null or char_length("campaigns"."rss_last_error") <= 500);--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_kind" CHECK ("campaigns"."kind" in ('regular', 'automation', 'transactional', 'rss'));--> statement-breakpoint
-- An issue names its RSS campaign (ADR-0029). Deleting the RSS campaign keeps
-- its issues (they were sent) and clears only this column.
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_rss_parent_fk"
  FOREIGN KEY ("organisation_id", "rss_parent_id")
  REFERENCES "campaigns" ("organisation_id", "id")
  ON DELETE SET NULL ("rss_parent_id");
--> statement-breakpoint
-- RSS campaigns due a check, across organisations: ids only, for the worker,
-- which then reads each one under its organisation's row-level security. A
-- suspended organisation's feeds wait; once it is active again, each is
-- checked once (one issue with the posts since), not once per missed slot.
CREATE FUNCTION app_due_rss_campaigns(p_limit integer)
RETURNS TABLE (organisation_id uuid, campaign_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT c.organisation_id, c.id
  FROM campaigns c
  JOIN organisations o ON o.id = c.organisation_id AND o.status = 'active'
  WHERE c.kind = 'rss' AND c.status = 'sending' AND c.rss_next_check_at <= now()
  ORDER BY c.rss_next_check_at
  LIMIT least(greatest(p_limit, 1), 1000)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_due_rss_campaigns(integer) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    GRANT EXECUTE ON FUNCTION app_due_rss_campaigns(integer) TO mailora_app;
  END IF;
END
$$;
