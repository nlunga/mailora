CREATE TABLE "test_send_usage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organisation_id" uuid NOT NULL,
	"recipients" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "test_send_usage_recipients" CHECK ("test_send_usage"."recipients" between 1 and 5)
);
--> statement-breakpoint
ALTER TABLE "test_send_usage" ADD CONSTRAINT "test_send_usage_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "test_send_usage_org_created_idx" ON "test_send_usage" USING btree ("organisation_id","created_at");--> statement-breakpoint
CREATE INDEX "test_send_usage_created_idx" ON "test_send_usage" USING btree ("created_at");--> statement-breakpoint
-- The hourly limit on test emails is counted here (AUD-614), not from
-- campaign_test_sends, whose rows go when their campaign or design is deleted.
ALTER TABLE test_send_usage ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE test_send_usage FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY test_send_usage_select ON test_send_usage FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY test_send_usage_insert ON test_send_usage FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
-- Default privileges grant everything: the app may read and add, never take back.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    REVOKE UPDATE, DELETE, TRUNCATE ON test_send_usage FROM mailora_app;
  END IF;
END
$$;
--> statement-breakpoint
-- The last hour's tests still count after the update.
INSERT INTO test_send_usage (organisation_id, recipients, created_at)
SELECT organisation_id, cardinality(user_ids), created_at
FROM campaign_test_sends
WHERE created_at > now() - interval '1 hour';
--> statement-breakpoint
-- As in migration 0014, plus the usage record, a day old. Same signature, so
-- grants are kept. Returns the test sends deleted, as before.
CREATE OR REPLACE FUNCTION app_purge_old_campaign_test_sends(p_batch integer)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  deleted integer;
BEGIN
  DELETE FROM test_send_usage WHERE created_at <= now() - interval '1 day';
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
