CREATE TABLE "automation_step_retention" (
	"id" smallint PRIMARY KEY NOT NULL,
	"through_finished_at" timestamp with time zone NOT NULL,
	"through_run_id" bigint NOT NULL,
	CONSTRAINT "automation_step_retention_single" CHECK ("automation_step_retention"."id" = 1)
);
--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD COLUMN "contact_id" uuid;--> statement-breakpoint
CREATE INDEX "automation_runs_finished_idx" ON "automation_runs" USING btree ("finished_at","id") WHERE "automation_runs"."finished_at" is not null;--> statement-breakpoint
CREATE INDEX "webhook_deliveries_contact_idx" ON "webhook_deliveries" USING btree ("organisation_id","contact_id") WHERE "webhook_deliveries"."contact_id" is not null;--> statement-breakpoint
-- ---- AUD-234: erase a deleted contact's data from webhook deliveries ----------
-- The contact a payload describes, for rows written before this migration.
UPDATE webhook_deliveries
SET contact_id = (payload->'data'->'contact'->>'id')::uuid
WHERE contact_id IS NULL
  AND payload->'data'->'contact'->>'id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
--> statement-breakpoint
-- The person's data in a payload is all in data.contact (email, names, fields,
-- status, tags). Erasing keeps only its id and marks the payload; the event's
-- other details (an order's id, total and items, the form, the campaign) stay.
CREATE FUNCTION app_erased_webhook_payload(p_payload jsonb, p_contact uuid)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT jsonb_set(
    jsonb_set(p_payload, '{data,contact}', jsonb_build_object('id', p_contact)),
    '{data,erased}',
    'true'::jsonb
  );
$$;
--> statement-breakpoint
-- A contact.deleted event keeps the address only until it has been delivered
-- (or given up on): the receiver needs it to delete the person on its side.
CREATE FUNCTION app_erase_finished_contact_deleted() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.contact_id IS NOT NULL THEN
    NEW.payload := app_erased_webhook_payload(NEW.payload, NEW.contact_id);
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER webhook_deliveries_erase_contact_deleted
BEFORE UPDATE OF status ON webhook_deliveries
FOR EACH ROW
WHEN (NEW.event_type = 'contact.deleted' AND OLD.status = 'pending' AND NEW.status <> 'pending')
EXECUTE FUNCTION app_erase_finished_contact_deleted();
--> statement-breakpoint
-- Deliveries already held for contacts deleted before this migration, and
-- contact.deleted events already finished.
UPDATE webhook_deliveries d
SET payload = app_erased_webhook_payload(d.payload, d.contact_id)
WHERE d.contact_id IS NOT NULL
  AND NOT coalesce((d.payload->'data'->>'erased')::boolean, false)
  AND (
    (d.event_type = 'contact.deleted' AND d.status <> 'pending')
    OR (d.event_type <> 'contact.deleted'
        AND NOT EXISTS (
          SELECT 1 FROM contacts c
          WHERE c.organisation_id = d.organisation_id AND c.id = d.contact_id))
  );
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_erased_webhook_payload(jsonb, uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_erase_finished_contact_deleted() FROM PUBLIC;
--> statement-breakpoint
-- ---- AUD-202: step history kept for 90 days after a run finishes --------------
-- Steps removed by retention do not lower the per-step totals (they were done).
-- The flag is transaction-local and set by the purge below; another role
-- setting it would only keep its own organisation's totals higher.
CREATE OR REPLACE FUNCTION app_count_automation_run_steps() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO automation_node_counts AS c (organisation_id, automation_id, node_id, done)
    SELECT s.organisation_id, s.automation_id, s.node_id, 1 * count(*) FROM new_rows s
    WHERE s.outcome IN ('done', 'skipped')
      AND EXISTS (SELECT 1 FROM automations a WHERE a.id = s.automation_id)
    GROUP BY 1, 2, 3
    ORDER BY 2, 3
    ON CONFLICT (automation_id, node_id) DO UPDATE SET done = c.done + excluded.done;
  ELSIF coalesce(current_setting('mailora.step_retention', true), '') <> 'on' THEN
    INSERT INTO automation_node_counts AS c (organisation_id, automation_id, node_id, done)
    SELECT s.organisation_id, s.automation_id, s.node_id, -1 * count(*) FROM old_rows s
    WHERE s.outcome IN ('done', 'skipped')
      AND EXISTS (SELECT 1 FROM automations a WHERE a.id = s.automation_id)
    GROUP BY 1, 2, 3
    ORDER BY 2, 3
    ON CONFLICT (automation_id, node_id) DO UPDATE SET done = c.done + excluded.done;
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
INSERT INTO automation_step_retention (id, through_finished_at, through_run_id)
VALUES (1, '-infinity', 0);
--> statement-breakpoint
-- Removes the steps of the next p_batch runs (at most 10,000) that finished
-- more than p_days ago (never under 90), walking finished runs in order from
-- where it last stopped, so no run is looked at twice. Returns how many runs it
-- covered: fewer than p_batch means it has caught up. The marker row lock
-- keeps two purges from overlapping.
CREATE FUNCTION app_purge_automation_steps(p_days integer, p_batch integer)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  cutoff timestamptz := now() - make_interval(days => greatest(p_days, 90));
  mark_at timestamptz;
  mark_id bigint;
  run_ids bigint[];
  last_at timestamptz;
  last_id bigint;
BEGIN
  INSERT INTO automation_step_retention (id, through_finished_at, through_run_id)
  VALUES (1, '-infinity', 0) ON CONFLICT (id) DO NOTHING;
  SELECT through_finished_at, through_run_id INTO mark_at, mark_id
  FROM automation_step_retention WHERE id = 1 FOR UPDATE;
  SELECT array_agg(p.id ORDER BY p.finished_at, p.id),
         (array_agg(p.finished_at ORDER BY p.finished_at DESC, p.id DESC))[1],
         (array_agg(p.id ORDER BY p.finished_at DESC, p.id DESC))[1]
  INTO run_ids, last_at, last_id
  FROM (
    SELECT r.id, r.finished_at FROM automation_runs r
    WHERE r.finished_at IS NOT NULL
      AND r.finished_at < cutoff
      AND (r.finished_at, r.id) > (mark_at, mark_id)
    ORDER BY r.finished_at, r.id
    LIMIT least(greatest(p_batch, 1), 10000)
  ) p;
  IF run_ids IS NULL THEN
    RETURN 0;
  END IF;
  PERFORM set_config('mailora.step_retention', 'on', true);
  DELETE FROM automation_run_steps WHERE run_id = ANY (run_ids);
  PERFORM set_config('mailora.step_retention', 'off', true);
  UPDATE automation_step_retention
  SET through_finished_at = last_at, through_run_id = last_id WHERE id = 1;
  RETURN cardinality(run_ids);
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_purge_automation_steps(integer, integer) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    REVOKE ALL ON automation_step_retention FROM mailora_app;
    GRANT EXECUTE ON FUNCTION app_erased_webhook_payload(jsonb, uuid) TO mailora_app;
    GRANT EXECUTE ON FUNCTION app_erase_finished_contact_deleted() TO mailora_app;
    GRANT EXECUTE ON FUNCTION app_purge_automation_steps(integer, integer) TO mailora_app;
  END IF;
END
$$;
