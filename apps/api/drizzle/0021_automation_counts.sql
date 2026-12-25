CREATE TABLE "automation_node_counts" (
	"organisation_id" uuid NOT NULL,
	"automation_id" uuid NOT NULL,
	"node_id" text NOT NULL,
	"current" bigint DEFAULT 0 NOT NULL,
	"done" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "automation_node_counts_pkey" PRIMARY KEY("automation_id","node_id")
);
--> statement-breakpoint
CREATE TABLE "automation_run_counts" (
	"organisation_id" uuid NOT NULL,
	"automation_id" uuid NOT NULL,
	"status" text NOT NULL,
	"n" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "automation_run_counts_pkey" PRIMARY KEY("automation_id","status")
);
--> statement-breakpoint
ALTER TABLE "automation_node_counts" ADD CONSTRAINT "automation_node_counts_automation_fk" FOREIGN KEY ("organisation_id","automation_id") REFERENCES "public"."automations"("organisation_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_run_counts" ADD CONSTRAINT "automation_run_counts_automation_fk" FOREIGN KEY ("organisation_id","automation_id") REFERENCES "public"."automations"("organisation_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
-- AUD-213: counts for the automation list (runs by status) and the builder
-- (contacts on each step now, times each step was done or skipped) used to scan every run
-- and every step-history row on each view. These tables keep them, exact, through
-- statement-level triggers: every write path (enrolment, the worker, retries,
-- cascades from deleting a contact or an automation) is counted, and a bulk
-- enrolment is one aggregated update. Only the triggers write them.
ALTER TABLE automation_run_counts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE automation_run_counts FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY automation_run_counts_select ON automation_run_counts FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
ALTER TABLE automation_node_counts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE automation_node_counts FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY automation_node_counts_select ON automation_node_counts FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON automation_run_counts, automation_node_counts FROM mailora_app;
    GRANT SELECT ON automation_run_counts, automation_node_counts TO mailora_app;
  END IF;
END
$$;
--> statement-breakpoint
-- Backfill from what exists (automations are unreleased; development data only).
INSERT INTO automation_run_counts (organisation_id, automation_id, status, n)
SELECT organisation_id, automation_id, status, count(*) FROM automation_runs GROUP BY 1, 2, 3;
--> statement-breakpoint
INSERT INTO automation_node_counts (organisation_id, automation_id, node_id, current, done)
SELECT organisation_id, automation_id, node_id, sum(current), sum(done) FROM (
  SELECT organisation_id, automation_id, node_id, count(*) AS current, 0 AS done
  FROM automation_runs WHERE status IN ('active', 'waiting') AND node_id IS NOT NULL GROUP BY 1, 2, 3
  UNION ALL
  SELECT organisation_id, automation_id, node_id, 0, count(*)
  FROM automation_run_steps WHERE outcome IN ('done', 'skipped') GROUP BY 1, 2, 3
) x GROUP BY 1, 2, 3;
--> statement-breakpoint
-- Trigger functions run as the owner: they only apply the changed rows' own
-- counts, and the tables are read-only to the app.
CREATE FUNCTION app_count_automation_runs() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    WITH d AS (
      SELECT organisation_id, automation_id, status, node_id, 1 AS k FROM new_rows
    ), statuses AS (
      INSERT INTO automation_run_counts AS c (organisation_id, automation_id, status, n)
      SELECT d.organisation_id, d.automation_id, d.status, sum(d.k) FROM d
      WHERE EXISTS (SELECT 1 FROM automations a WHERE a.id = d.automation_id)
      GROUP BY 1, 2, 3 HAVING sum(d.k) <> 0
      ORDER BY 2, 3
      ON CONFLICT (automation_id, status) DO UPDATE SET n = c.n + excluded.n
    )
    INSERT INTO automation_node_counts AS c (organisation_id, automation_id, node_id, current)
    SELECT d.organisation_id, d.automation_id, d.node_id, sum(d.k) FROM d
    WHERE d.status IN ('active', 'waiting') AND d.node_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM automations a WHERE a.id = d.automation_id)
    GROUP BY 1, 2, 3 HAVING sum(d.k) <> 0
    ORDER BY 2, 3
    ON CONFLICT (automation_id, node_id) DO UPDATE SET current = c.current + excluded.current;
  ELSIF TG_OP = 'UPDATE' THEN
    WITH d AS (
      SELECT organisation_id, automation_id, status, node_id, 1 AS k FROM new_rows
      UNION ALL
      SELECT organisation_id, automation_id, status, node_id, -1 AS k FROM old_rows
    ), statuses AS (
      INSERT INTO automation_run_counts AS c (organisation_id, automation_id, status, n)
      SELECT d.organisation_id, d.automation_id, d.status, sum(d.k) FROM d
      WHERE EXISTS (SELECT 1 FROM automations a WHERE a.id = d.automation_id)
      GROUP BY 1, 2, 3 HAVING sum(d.k) <> 0
      ORDER BY 2, 3
      ON CONFLICT (automation_id, status) DO UPDATE SET n = c.n + excluded.n
    )
    INSERT INTO automation_node_counts AS c (organisation_id, automation_id, node_id, current)
    SELECT d.organisation_id, d.automation_id, d.node_id, sum(d.k) FROM d
    WHERE d.status IN ('active', 'waiting') AND d.node_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM automations a WHERE a.id = d.automation_id)
    GROUP BY 1, 2, 3 HAVING sum(d.k) <> 0
    ORDER BY 2, 3
    ON CONFLICT (automation_id, node_id) DO UPDATE SET current = c.current + excluded.current;
  ELSE
    WITH d AS (
      SELECT organisation_id, automation_id, status, node_id, -1 AS k FROM old_rows
    ), statuses AS (
      INSERT INTO automation_run_counts AS c (organisation_id, automation_id, status, n)
      SELECT d.organisation_id, d.automation_id, d.status, sum(d.k) FROM d
      WHERE EXISTS (SELECT 1 FROM automations a WHERE a.id = d.automation_id)
      GROUP BY 1, 2, 3 HAVING sum(d.k) <> 0
      ORDER BY 2, 3
      ON CONFLICT (automation_id, status) DO UPDATE SET n = c.n + excluded.n
    )
    INSERT INTO automation_node_counts AS c (organisation_id, automation_id, node_id, current)
    SELECT d.organisation_id, d.automation_id, d.node_id, sum(d.k) FROM d
    WHERE d.status IN ('active', 'waiting') AND d.node_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM automations a WHERE a.id = d.automation_id)
    GROUP BY 1, 2, 3 HAVING sum(d.k) <> 0
    ORDER BY 2, 3
    ON CONFLICT (automation_id, node_id) DO UPDATE SET current = c.current + excluded.current;
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE FUNCTION app_count_automation_run_steps() RETURNS trigger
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
  ELSE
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
REVOKE ALL ON FUNCTION app_count_automation_runs() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_count_automation_run_steps() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER automation_runs_count_insert AFTER INSERT ON automation_runs
REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app_count_automation_runs();
--> statement-breakpoint
CREATE TRIGGER automation_runs_count_update AFTER UPDATE ON automation_runs
REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app_count_automation_runs();
--> statement-breakpoint
CREATE TRIGGER automation_runs_count_delete AFTER DELETE ON automation_runs
REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app_count_automation_runs();
--> statement-breakpoint
CREATE TRIGGER automation_run_steps_count_insert AFTER INSERT ON automation_run_steps
REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app_count_automation_run_steps();
--> statement-breakpoint
CREATE TRIGGER automation_run_steps_count_delete AFTER DELETE ON automation_run_steps
REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app_count_automation_run_steps();
