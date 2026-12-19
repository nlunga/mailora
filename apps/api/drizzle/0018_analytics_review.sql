CREATE INDEX "campaign_recipients_org_delivered_idx" ON "campaign_recipients" USING btree ("organisation_id","delivered_at") WHERE "campaign_recipients"."delivered_at" is not null;--> statement-breakpoint
-- The rollup now takes a campaign's marks inside the transaction that
-- refreshes it (slice 15 review): a crash or kill rolls the delete back, so
-- no mark is lost. Listing marks across organisations stays a definer
-- function; deleting them is the tenant's own.
CREATE POLICY analytics_dirty_delete ON analytics_dirty FOR DELETE USING (organisation_id = app_current_org_id());
--> statement-breakpoint
DROP FUNCTION IF EXISTS app_take_dirty_campaigns(integer);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_dirty_campaigns(p_limit integer)
RETURNS TABLE (organisation_id uuid, campaign_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT d.organisation_id, d.campaign_id FROM analytics_dirty d
  ORDER BY d.marked_at
  LIMIT least(greatest(p_limit, 1), 1000)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_dirty_campaigns(integer) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    GRANT EXECUTE ON FUNCTION app_dirty_campaigns(integer) TO mailora_app;
  END IF;
END
$$;
