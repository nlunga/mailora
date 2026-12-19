ALTER TABLE "campaign_test_sends" DROP CONSTRAINT "campaign_test_sends_status";--> statement-breakpoint
ALTER TABLE "campaigns" DROP CONSTRAINT "campaigns_design_fk";
--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_design_fk" FOREIGN KEY ("organisation_id","design_id") REFERENCES "public"."email_designs"("organisation_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_test_sends" ADD CONSTRAINT "campaign_test_sends_status" CHECK ("campaign_test_sends"."status" in ('queued', 'sending', 'sent', 'failed'));--> statement-breakpoint
-- Campaigns still "scheduled" well past their time: the dispatch job ran out
-- of retries, expired or never ran. Mark them failed with a plain reason and
-- audit it (AUD-136). Rows a dispatch job holds are skipped and retried next
-- run. SECURITY DEFINER because the hourly job has no organisation context;
-- it takes no tenant input and touches only stale scheduled campaigns.
CREATE FUNCTION app_fail_stalled_campaigns(p_hours integer)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  failed integer;
BEGIN
  WITH stalled AS (
    SELECT id FROM campaigns
    WHERE status = 'scheduled'
      AND scheduled_at <= now() - make_interval(hours => greatest(p_hours, 1))
    FOR UPDATE SKIP LOCKED
  ), updated AS (
    UPDATE campaigns c
    SET status = 'failed',
        failure_reason = 'Not sent: it could not be prepared for sending at its scheduled time. Duplicate it to try again.',
        updated_at = now()
    FROM stalled s
    WHERE c.id = s.id
    RETURNING c.organisation_id, c.id
  )
  INSERT INTO audit_logs (organisation_id, actor_user_id, action, target_type, target_id, metadata)
  SELECT organisation_id, NULL, 'campaign.failed', 'campaign', id::text,
         jsonb_build_object('reason', 'stalled')
  FROM updated;
  GET DIAGNOSTICS failed = ROW_COUNT;
  RETURN failed;
END
$$;
--> statement-breakpoint
-- Test sends: clear the content of any that stalled or failed (an hour is far
-- longer than sending takes), then delete rows a week old (AUD-137).
CREATE OR REPLACE FUNCTION app_purge_old_campaign_test_sends(p_batch integer)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  deleted integer;
BEGIN
  UPDATE campaign_test_sends
  SET status = 'failed', html = NULL, text = NULL, merge = NULL
  WHERE (status IN ('queued', 'sending') AND created_at <= now() - interval '1 hour')
     OR (status = 'failed' AND html IS NOT NULL);
  DELETE FROM campaign_test_sends t
  USING (
    SELECT id FROM campaign_test_sends
    WHERE created_at <= now() - interval '7 days'
    LIMIT least(greatest(p_batch, 1), 10000)
  ) d
  WHERE t.id = d.id;
  GET DIAGNOSTICS deleted = ROW_COUNT;
  RETURN deleted;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_fail_stalled_campaigns(integer) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    GRANT EXECUTE ON FUNCTION app_fail_stalled_campaigns(integer) TO mailora_app;
  END IF;
END
$$;
