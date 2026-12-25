ALTER TYPE "public"."consent_source" ADD VALUE 'automation';--> statement-breakpoint
CREATE TABLE "automation_run_steps" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "automation_run_steps_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"organisation_id" uuid NOT NULL,
	"automation_id" uuid NOT NULL,
	"run_id" bigint NOT NULL,
	"node_id" text NOT NULL,
	"node_type" text NOT NULL,
	"outcome" text NOT NULL,
	"detail" text,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "automation_run_steps_outcome" CHECK ("automation_run_steps"."outcome" in ('done', 'skipped', 'failed', 'retrying', 'waiting')),
	CONSTRAINT "automation_run_steps_detail_length" CHECK (char_length(coalesce("automation_run_steps"."detail", '')) <= 300)
);
--> statement-breakpoint
CREATE TABLE "automation_runs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "automation_runs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"organisation_id" uuid NOT NULL,
	"automation_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"node_id" text,
	"wake_at" timestamp with time zone,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"reason" text,
	"entered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "automation_runs_status" CHECK ("automation_runs"."status" in ('active', 'waiting', 'completed', 'exited', 'failed', 'cancelled')),
	CONSTRAINT "automation_runs_live" CHECK (("automation_runs"."status" in ('active', 'waiting')) = ("automation_runs"."finished_at" is null)),
	CONSTRAINT "automation_runs_reason_length" CHECK (char_length(coalesce("automation_runs"."reason", '')) <= 300)
);
--> statement-breakpoint
CREATE TABLE "automations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organisation_id" uuid NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"audience_id" uuid,
	"trigger" jsonb NOT NULL,
	"graph" jsonb NOT NULL,
	"published_trigger" jsonb,
	"published_graph" jsonb,
	"reentry" text DEFAULT 'once' NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"activated_at" timestamp with time zone,
	"date_swept_on" date,
	"activity_watermark" timestamp with time zone,
	"webhook_secret_enc" text,
	"created_by_user_id" uuid,
	"updated_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "automations_name_length" CHECK (char_length("automations"."name") between 1 and 120),
	CONSTRAINT "automations_status" CHECK ("automations"."status" in ('draft', 'active', 'paused')),
	CONSTRAINT "automations_reentry" CHECK ("automations"."reentry" in ('once', 'repeat')),
	CONSTRAINT "automations_published" CHECK ("automations"."status" = 'draft' or ("automations"."published_graph" is not null and "automations"."published_trigger" is not null))
);
--> statement-breakpoint
DROP INDEX "campaign_recipients_campaign_contact_key";--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD COLUMN "run_id" bigint;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "kind" text DEFAULT 'regular' NOT NULL;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "automation_id" uuid;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "automation_retired_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "automation_runs_org_id_key" ON "automation_runs" USING btree ("organisation_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "automations_org_id_key" ON "automations" USING btree ("organisation_id","id");--> statement-breakpoint
ALTER TABLE "automation_run_steps" ADD CONSTRAINT "automation_run_steps_run_fk" FOREIGN KEY ("organisation_id","run_id") REFERENCES "public"."automation_runs"("organisation_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_automation_fk" FOREIGN KEY ("organisation_id","automation_id") REFERENCES "public"."automations"("organisation_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_contact_fk" FOREIGN KEY ("organisation_id","contact_id") REFERENCES "public"."contacts"("organisation_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automations" ADD CONSTRAINT "automations_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automations" ADD CONSTRAINT "automations_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automations" ADD CONSTRAINT "automations_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "automation_run_steps_run_idx" ON "automation_run_steps" USING btree ("run_id","id");--> statement-breakpoint
CREATE INDEX "automation_run_steps_node_idx" ON "automation_run_steps" USING btree ("automation_id","node_id");--> statement-breakpoint
CREATE UNIQUE INDEX "automation_runs_live_key" ON "automation_runs" USING btree ("automation_id","contact_id") WHERE "automation_runs"."status" in ('active', 'waiting');--> statement-breakpoint
CREATE INDEX "automation_runs_due_idx" ON "automation_runs" USING btree ("wake_at") WHERE "automation_runs"."status" in ('active', 'waiting');--> statement-breakpoint
CREATE INDEX "automation_runs_automation_idx" ON "automation_runs" USING btree ("automation_id","id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "automation_runs_automation_contact_idx" ON "automation_runs" USING btree ("automation_id","contact_id","entered_at");--> statement-breakpoint
CREATE INDEX "automation_runs_contact_idx" ON "automation_runs" USING btree ("organisation_id","contact_id");--> statement-breakpoint
CREATE INDEX "automations_org_updated_idx" ON "automations" USING btree ("organisation_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "automations_active_idx" ON "automations" USING btree ("organisation_id") WHERE "automations"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "campaign_recipients_campaign_run_key" ON "campaign_recipients" USING btree ("campaign_id","run_id") WHERE "campaign_recipients"."run_id" is not null;--> statement-breakpoint
CREATE INDEX "campaigns_org_automation_idx" ON "campaigns" USING btree ("organisation_id","automation_id") WHERE "campaigns"."automation_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "campaign_recipients_campaign_contact_key" ON "campaign_recipients" USING btree ("campaign_id","contact_id") WHERE "campaign_recipients"."run_id" is null;--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_kind" CHECK ("campaigns"."kind" in ('regular', 'automation'));
--> statement-breakpoint
-- Automations (ADR-0013): references written by hand to clear only the named column.
ALTER TABLE "automations" ADD CONSTRAINT "automations_audience_fk" FOREIGN KEY ("organisation_id","audience_id") REFERENCES "public"."audiences"("organisation_id","id") ON DELETE SET NULL ("audience_id");
--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_automation_fk" FOREIGN KEY ("organisation_id","automation_id") REFERENCES "public"."automations"("organisation_id","id") ON DELETE SET NULL ("automation_id");
--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_automation_kind" CHECK ("automation_id" IS NULL OR "kind" = 'automation');
--> statement-breakpoint
ALTER TABLE automations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE automations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY automations_select ON automations FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY automations_insert ON automations FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY automations_update ON automations FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY automations_delete ON automations FOR DELETE USING (organisation_id = app_current_org_id());
--> statement-breakpoint
ALTER TABLE automation_runs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE automation_runs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY automation_runs_select ON automation_runs FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY automation_runs_insert ON automation_runs FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY automation_runs_update ON automation_runs FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY automation_runs_delete ON automation_runs FOR DELETE USING (organisation_id = app_current_org_id());
--> statement-breakpoint
-- History is appended and read; never changed.
ALTER TABLE automation_run_steps ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE automation_run_steps FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY automation_run_steps_select ON automation_run_steps FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY automation_run_steps_insert ON automation_run_steps FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
-- Runs due now in active automations, across organisations (ids only): the
-- worker then claims each inside its organisation with FOR UPDATE SKIP LOCKED.
-- A paused automation's runs wait where they are.
CREATE FUNCTION app_due_automation_runs(p_limit integer)
RETURNS TABLE (organisation_id uuid, run_id bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT r.organisation_id, r.id
  FROM automation_runs r
  JOIN automations a ON a.id = r.automation_id AND a.status = 'active'
  WHERE r.status IN ('active', 'waiting') AND r.wake_at <= now()
  ORDER BY r.wake_at
  LIMIT least(greatest(p_limit, 1), 1000)
$$;
--> statement-breakpoint
-- Active automations with a trigger the sweep handles (dates, campaign activity).
CREATE FUNCTION app_swept_automations(p_limit integer)
RETURNS TABLE (organisation_id uuid, automation_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT a.organisation_id, a.id
  FROM automations a
  WHERE a.status = 'active'
    AND a.published_trigger ->> 'type' IN ('date', 'campaign_activity')
  ORDER BY a.id
  LIMIT least(greatest(p_limit, 1), 10000)
$$;
--> statement-breakpoint
-- An automation's email waits idle in 'sending' between contacts: it needs a
-- delivery job only while it has recipients to send to.
CREATE OR REPLACE FUNCTION app_campaigns_in_delivery(p_limit integer)
RETURNS TABLE (organisation_id uuid, campaign_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT c.organisation_id, c.id
  FROM campaigns c
  WHERE c.status IN ('queued', 'sending')
    AND (c.kind = 'regular' OR EXISTS (
      SELECT 1 FROM campaign_recipients r
      WHERE r.campaign_id = c.id AND r.status IN ('pending', 'sending')))
  ORDER BY c.queued_at NULLS LAST
  LIMIT least(greatest(p_limit, 1), 10000)
$$;
--> statement-breakpoint
-- Automation emails are refreshed when marked (each delivery run marks them),
-- not every five minutes for as long as the automation runs.
CREATE OR REPLACE FUNCTION app_campaigns_for_rollup(p_limit integer)
RETURNS TABLE (organisation_id uuid, campaign_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT c.organisation_id, c.id
  FROM campaigns c
  LEFT JOIN campaign_stats s ON s.campaign_id = c.id
  WHERE c.started_at IS NOT NULL
    AND (s.campaign_id IS NULL
         OR (c.kind = 'regular' AND (c.status IN ('queued', 'sending', 'paused')
                                     OR c.completed_at > now() - interval '2 hours')))
  ORDER BY c.started_at DESC
  LIMIT least(greatest(p_limit, 1), 1000)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_due_automation_runs(integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_swept_automations(integer) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    GRANT EXECUTE ON FUNCTION app_due_automation_runs(integer) TO mailora_app;
    GRANT EXECUTE ON FUNCTION app_swept_automations(integer) TO mailora_app;
  END IF;
END
$$;
