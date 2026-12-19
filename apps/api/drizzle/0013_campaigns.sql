CREATE TYPE "public"."campaign_status" AS ENUM('draft', 'scheduled', 'queued', 'sending', 'completed', 'paused', 'cancelled', 'failed');--> statement-breakpoint
CREATE TABLE "campaign_recipients" (
	"organisation_id" uuid NOT NULL,
	"campaign_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "campaign_recipients_pkey" PRIMARY KEY("campaign_id","contact_id"),
	CONSTRAINT "campaign_recipients_status" CHECK ("campaign_recipients"."status" in ('pending'))
);
--> statement-breakpoint
CREATE TABLE "campaign_test_sends" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organisation_id" uuid NOT NULL,
	"campaign_id" uuid NOT NULL,
	"requested_by_user_id" uuid,
	"user_ids" uuid[] NOT NULL,
	"subject" text NOT NULL,
	"html" text,
	"text" text,
	"merge" jsonb,
	"status" text DEFAULT 'queued' NOT NULL,
	"sent_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	CONSTRAINT "campaign_test_sends_status" CHECK ("campaign_test_sends"."status" in ('queued', 'sent', 'failed')),
	CONSTRAINT "campaign_test_sends_recipients" CHECK (cardinality("campaign_test_sends"."user_ids") between 1 and 5)
);
--> statement-breakpoint
CREATE TABLE "campaigns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organisation_id" uuid NOT NULL,
	"name" text NOT NULL,
	"status" "campaign_status" DEFAULT 'draft' NOT NULL,
	"design_id" uuid NOT NULL,
	"from_name" text DEFAULT '' NOT NULL,
	"from_email" text DEFAULT '' NOT NULL,
	"reply_to" text DEFAULT '' NOT NULL,
	"subject" text DEFAULT '' NOT NULL,
	"audience_id" uuid,
	"segment_id" uuid,
	"exclude_audience_ids" uuid[] DEFAULT '{}' NOT NULL,
	"exclude_segment_ids" uuid[] DEFAULT '{}' NOT NULL,
	"scheduled_at" timestamp with time zone,
	"queued_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"archived_at" timestamp with time zone,
	"recipient_count" integer,
	"sent_document" jsonb,
	"failure_reason" text,
	"created_by_user_id" uuid,
	"updated_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "campaigns_name_length" CHECK (char_length("campaigns"."name") between 1 and 120),
	CONSTRAINT "campaigns_exclusions" CHECK (cardinality("campaigns"."exclude_audience_ids") <= 5 and cardinality("campaigns"."exclude_segment_ids") <= 5),
	CONSTRAINT "campaigns_schedule" CHECK ("campaigns"."status" not in ('scheduled', 'queued') or "campaigns"."scheduled_at" is not null),
	CONSTRAINT "campaigns_recipient_count_nonnegative" CHECK ("campaigns"."recipient_count" is null or "campaigns"."recipient_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "email_designs" DROP CONSTRAINT "email_designs_kind";--> statement-breakpoint
CREATE UNIQUE INDEX "campaigns_org_id_key" ON "campaigns" USING btree ("organisation_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "campaigns_design_key" ON "campaigns" USING btree ("design_id");--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD CONSTRAINT "campaign_recipients_campaign_fk" FOREIGN KEY ("organisation_id","campaign_id") REFERENCES "public"."campaigns"("organisation_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD CONSTRAINT "campaign_recipients_contact_fk" FOREIGN KEY ("organisation_id","contact_id") REFERENCES "public"."contacts"("organisation_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_test_sends" ADD CONSTRAINT "campaign_test_sends_requested_by_user_id_users_id_fk" FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_test_sends" ADD CONSTRAINT "campaign_test_sends_campaign_fk" FOREIGN KEY ("organisation_id","campaign_id") REFERENCES "public"."campaigns"("organisation_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_design_fk" FOREIGN KEY ("organisation_id","design_id") REFERENCES "public"."email_designs"("organisation_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "campaign_recipients_contact_idx" ON "campaign_recipients" USING btree ("organisation_id","contact_id");--> statement-breakpoint
CREATE INDEX "campaign_test_sends_org_created_idx" ON "campaign_test_sends" USING btree ("organisation_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "campaigns_org_updated_idx" ON "campaigns" USING btree ("organisation_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "email_designs" ADD CONSTRAINT "email_designs_kind" CHECK ("email_designs"."kind" in ('design', 'template', 'campaign'));--> statement-breakpoint
-- Audience and segment references stay inside the organisation; deleting the
-- audience or segment clears only that column (PostgreSQL 15+), never organisation_id.
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_audience_fk" FOREIGN KEY ("organisation_id","audience_id") REFERENCES "public"."audiences"("organisation_id","id") ON DELETE SET NULL ("audience_id");
--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_segment_fk" FOREIGN KEY ("organisation_id","segment_id") REFERENCES "public"."segments"("organisation_id","id") ON DELETE SET NULL ("segment_id");
--> statement-breakpoint
-- Row-level security (ADR-0003). Recipients have no UPDATE policy until the
-- delivery engine records delivery state (slice 13).
ALTER TABLE campaigns ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE campaigns FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY campaigns_select ON campaigns FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY campaigns_insert ON campaigns FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY campaigns_update ON campaigns FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY campaigns_delete ON campaigns FOR DELETE USING (organisation_id = app_current_org_id());
--> statement-breakpoint
ALTER TABLE campaign_recipients ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE campaign_recipients FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY campaign_recipients_select ON campaign_recipients FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY campaign_recipients_insert ON campaign_recipients FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY campaign_recipients_delete ON campaign_recipients FOR DELETE USING (organisation_id = app_current_org_id());
--> statement-breakpoint
ALTER TABLE campaign_test_sends ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE campaign_test_sends FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY campaign_test_sends_select ON campaign_test_sends FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY campaign_test_sends_insert ON campaign_test_sends FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY campaign_test_sends_update ON campaign_test_sends FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY campaign_test_sends_delete ON campaign_test_sends FOR DELETE USING (organisation_id = app_current_org_id());
--> statement-breakpoint
-- Purges test-send rows a week after they were made (whatever their status):
-- sent ones are already emptied, and failed ones still hold rendered content.
-- Takes no table, column or organisation input.
CREATE FUNCTION app_purge_old_campaign_test_sends(p_batch integer)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  deleted integer;
BEGIN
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
REVOKE ALL ON FUNCTION app_purge_old_campaign_test_sends(integer) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    GRANT EXECUTE ON FUNCTION app_purge_old_campaign_test_sends(integer) TO mailora_app;
  END IF;
END
$$;
