CREATE TABLE "campaign_contents" (
	"organisation_id" uuid NOT NULL,
	"campaign_id" uuid PRIMARY KEY NOT NULL,
	"html" text NOT NULL,
	"text" text NOT NULL,
	"merge" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "campaign_recipients" DROP CONSTRAINT "campaign_recipients_status";--> statement-breakpoint
ALTER TABLE "campaign_recipients" DROP CONSTRAINT "campaign_recipients_contact_fk";
--> statement-breakpoint
ALTER TABLE "campaign_recipients" DROP CONSTRAINT "campaign_recipients_pkey";--> statement-breakpoint
ALTER TABLE "campaign_recipients" ALTER COLUMN "contact_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD COLUMN "id" bigint PRIMARY KEY NOT NULL GENERATED ALWAYS AS IDENTITY (sequence name "campaign_recipients_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1);--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD COLUMN "failure" text;--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD COLUMN "attempts" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD COLUMN "next_attempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD COLUMN "claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD COLUMN "sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD COLUMN "provider_message_id" text;--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD COLUMN "delivered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD COLUMN "bounced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD COLUMN "bounce_type" text;--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD COLUMN "complained_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD COLUMN "unsubscribed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "completed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "paused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "pause_reason" text;--> statement-breakpoint
ALTER TABLE "campaign_contents" ADD CONSTRAINT "campaign_contents_campaign_fk" FOREIGN KEY ("organisation_id","campaign_id") REFERENCES "public"."campaigns"("organisation_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "campaign_recipients_campaign_contact_key" ON "campaign_recipients" USING btree ("campaign_id","contact_id");--> statement-breakpoint
CREATE INDEX "campaign_recipients_campaign_status_idx" ON "campaign_recipients" USING btree ("campaign_id","status","id");--> statement-breakpoint
CREATE INDEX "campaign_recipients_message_idx" ON "campaign_recipients" USING btree ("provider_message_id") WHERE "campaign_recipients"."provider_message_id" is not null;--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD CONSTRAINT "campaign_recipients_failure" CHECK ("campaign_recipients"."failure" is null or "campaign_recipients"."failure" in ('rejected', 'refused_by_provider', 'gave_up', 'unknown_outcome', 'unsubscribed', 'not_active', 'suppressed', 'contact_deleted'));--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD CONSTRAINT "campaign_recipients_bounce_type" CHECK ("campaign_recipients"."bounce_type" is null or "campaign_recipients"."bounce_type" in ('hard', 'soft'));--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD CONSTRAINT "campaign_recipients_attempts" CHECK ("campaign_recipients"."attempts" between 0 and 10);--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD CONSTRAINT "campaign_recipients_status" CHECK ("campaign_recipients"."status" in ('pending', 'sending', 'sent', 'failed', 'skipped'));--> statement-breakpoint
-- Hand-written (Drizzle cannot express SET NULL on one column of a composite
-- key): a deleted contact keeps its campaign results, with contact_id cleared
-- (AUD-145). The organisation_id half of the key is never nulled.
ALTER TABLE campaign_recipients
  ADD CONSTRAINT campaign_recipients_contact_fk
  FOREIGN KEY (organisation_id, contact_id) REFERENCES contacts (organisation_id, id)
  ON DELETE SET NULL (contact_id);
--> statement-breakpoint
-- Delivery updates each recipient's state.
CREATE POLICY campaign_recipients_update ON campaign_recipients FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
ALTER TABLE campaign_contents ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE campaign_contents FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY campaign_contents_select ON campaign_contents FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY campaign_contents_insert ON campaign_contents FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY campaign_contents_delete ON campaign_contents FOR DELETE USING (organisation_id = app_current_org_id());
--> statement-breakpoint
-- Provider events (bounces, complaints, deliveries) arrive without a tenant:
-- find the one recipient a provider message id belongs to, and nothing else.
CREATE OR REPLACE FUNCTION app_find_campaign_recipient(p_message_id text)
RETURNS TABLE (organisation_id uuid, campaign_id uuid, recipient_id bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT r.organisation_id, r.campaign_id, r.id
  FROM campaign_recipients r
  WHERE r.provider_message_id = p_message_id
    AND p_message_id IS NOT NULL
    AND char_length(p_message_id) <= 500
  LIMIT 1
$$;
--> statement-breakpoint
-- Campaigns waiting for or in delivery, for the hourly sweep that makes sure
-- each has a delivery job (a lost job must not strand a campaign). Ids only.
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
  ORDER BY c.queued_at NULLS LAST
  LIMIT least(greatest(p_limit, 1), 10000)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_find_campaign_recipient(text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_campaigns_in_delivery(integer) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    GRANT EXECUTE ON FUNCTION app_find_campaign_recipient(text) TO mailora_app;
    GRANT EXECUTE ON FUNCTION app_campaigns_in_delivery(integer) TO mailora_app;
  END IF;
END
$$;
