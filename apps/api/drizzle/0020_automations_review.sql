-- Slice 16 independent review.
--
-- AUD-207: the automation step that queued each email, so "opened/clicked"
-- conditions still find the send after its email is revised. Automations are
-- unreleased, so no backfill.
--
-- AUD-208: due runs were taken oldest first across all organisations, so one
-- organisation's backlog (slow webhooks, a large enrolment) delayed everyone
-- else's. Now each active automation gives at most 25 of its oldest due runs
-- (one index probe each, so paused automations' runs are never scanned), each
-- organisation at most 25 per batch, and organisations are interleaved: every
-- organisation's oldest due run comes before any organisation's second.
DROP INDEX "automation_runs_due_idx";--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD COLUMN "node_id" text;--> statement-breakpoint
CREATE INDEX "automation_runs_due_idx" ON "automation_runs" USING btree ("automation_id","wake_at","id") WHERE "automation_runs"."status" in ('active', 'waiting');--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_due_automation_runs(p_limit integer)
RETURNS TABLE (organisation_id uuid, run_id bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT d.organisation_id, d.id
  FROM (
    SELECT r.organisation_id, r.id, r.wake_at,
           row_number() OVER (PARTITION BY r.organisation_id ORDER BY r.wake_at, r.id) AS turn
    FROM automations a
    CROSS JOIN LATERAL (
      SELECT r.organisation_id, r.id, r.wake_at
      FROM automation_runs r
      WHERE r.automation_id = a.id AND r.status IN ('active', 'waiting') AND r.wake_at <= now()
      ORDER BY r.wake_at, r.id
      LIMIT 25
    ) r
    WHERE a.status = 'active'
  ) d
  WHERE d.turn <= 25
  ORDER BY d.turn, d.wake_at, d.id
  LIMIT least(greatest(p_limit, 1), 1000)
$$;
--> statement-breakpoint
-- AUD-214: the sweep took at most 10,000 automations platform-wide, ordered by
-- id and including date automations already swept today, so beyond that the
-- rest were never swept. Now paged by id (`p_after`), leaving out date
-- automations already swept today (UTC, as the sweep itself).
DROP FUNCTION app_swept_automations(integer);
--> statement-breakpoint
CREATE FUNCTION app_swept_automations(p_after uuid, p_limit integer)
RETURNS TABLE (organisation_id uuid, automation_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT a.organisation_id, a.id
  FROM automations a
  WHERE a.status = 'active'
    AND (p_after IS NULL OR a.id > p_after)
    AND (a.published_trigger ->> 'type' = 'campaign_activity'
         OR (a.published_trigger ->> 'type' = 'date'
             AND a.date_swept_on IS DISTINCT FROM (now() AT TIME ZONE 'UTC')::date))
  ORDER BY a.id
  LIMIT least(greatest(p_limit, 1), 1000)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_swept_automations(uuid, integer) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    GRANT EXECUTE ON FUNCTION app_swept_automations(uuid, integer) TO mailora_app;
  END IF;
END
$$;
