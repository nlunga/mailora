CREATE TABLE "analytics_dirty" (
	"campaign_id" uuid PRIMARY KEY NOT NULL,
	"organisation_id" uuid NOT NULL,
	"marked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "campaign_links" (
	"organisation_id" uuid NOT NULL,
	"campaign_id" uuid NOT NULL,
	"idx" smallint NOT NULL,
	"url" text NOT NULL,
	CONSTRAINT "campaign_links_pkey" PRIMARY KEY("campaign_id","idx"),
	CONSTRAINT "campaign_links_idx" CHECK ("campaign_links"."idx" between 0 and 499),
	CONSTRAINT "campaign_links_url" CHECK (char_length("campaign_links"."url") between 8 and 2048)
);
--> statement-breakpoint
CREATE TABLE "campaign_stats" (
	"campaign_id" uuid PRIMARY KEY NOT NULL,
	"organisation_id" uuid NOT NULL,
	"refreshed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"recipients" integer DEFAULT 0 NOT NULL,
	"sent" integer DEFAULT 0 NOT NULL,
	"delivered" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"skipped" integer DEFAULT 0 NOT NULL,
	"hard_bounces" integer DEFAULT 0 NOT NULL,
	"soft_bounces" integer DEFAULT 0 NOT NULL,
	"complaints" integer DEFAULT 0 NOT NULL,
	"unsubscribes" integer DEFAULT 0 NOT NULL,
	"opens_unique" integer DEFAULT 0 NOT NULL,
	"opens_human_unique" integer DEFAULT 0 NOT NULL,
	"opens_total" integer DEFAULT 0 NOT NULL,
	"clicks_unique" integer DEFAULT 0 NOT NULL,
	"clicks_human_unique" integer DEFAULT 0 NOT NULL,
	"clicks_total" integer DEFAULT 0 NOT NULL,
	"links" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"devices" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"clients" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"timeline" jsonb DEFAULT '[]'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "email_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "email_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"organisation_id" uuid NOT NULL,
	"campaign_id" uuid NOT NULL,
	"recipient_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"link_idx" smallint,
	"agent" text NOT NULL,
	"client" text NOT NULL,
	"device" text NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_events_kind" CHECK ("email_events"."kind" in ('open', 'click')),
	CONSTRAINT "email_events_agent" CHECK ("email_events"."agent" in ('person', 'privacy_proxy', 'scanner')),
	CONSTRAINT "email_events_link" CHECK (("email_events"."kind" = 'click') = ("email_events"."link_idx" is not null))
);
--> statement-breakpoint
CREATE TABLE "org_daily_stats" (
	"organisation_id" uuid NOT NULL,
	"day" date NOT NULL,
	"sent" integer DEFAULT 0 NOT NULL,
	"delivered" integer DEFAULT 0 NOT NULL,
	"hard_bounces" integer DEFAULT 0 NOT NULL,
	"soft_bounces" integer DEFAULT 0 NOT NULL,
	"complaints" integer DEFAULT 0 NOT NULL,
	"unsubscribes" integer DEFAULT 0 NOT NULL,
	"human_opens" integer DEFAULT 0 NOT NULL,
	"human_clicks" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "org_daily_stats_pkey" PRIMARY KEY("organisation_id","day")
);
--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD COLUMN "opened_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD COLUMN "human_opened_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD COLUMN "open_count" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD COLUMN "clicked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD COLUMN "human_clicked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD COLUMN "click_count" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "track_opens" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "track_clicks" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "analytics_dirty" ADD CONSTRAINT "analytics_dirty_campaign_fk" FOREIGN KEY ("organisation_id","campaign_id") REFERENCES "public"."campaigns"("organisation_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_links" ADD CONSTRAINT "campaign_links_campaign_fk" FOREIGN KEY ("organisation_id","campaign_id") REFERENCES "public"."campaigns"("organisation_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_stats" ADD CONSTRAINT "campaign_stats_campaign_fk" FOREIGN KEY ("organisation_id","campaign_id") REFERENCES "public"."campaigns"("organisation_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_events" ADD CONSTRAINT "email_events_recipient_id_campaign_recipients_id_fk" FOREIGN KEY ("recipient_id") REFERENCES "public"."campaign_recipients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_events" ADD CONSTRAINT "email_events_campaign_fk" FOREIGN KEY ("organisation_id","campaign_id") REFERENCES "public"."campaigns"("organisation_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_daily_stats" ADD CONSTRAINT "org_daily_stats_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "campaign_stats_org_idx" ON "campaign_stats" USING btree ("organisation_id");--> statement-breakpoint
CREATE INDEX "email_events_campaign_idx" ON "email_events" USING btree ("campaign_id","kind","occurred_at");--> statement-breakpoint
CREATE INDEX "email_events_recipient_idx" ON "email_events" USING btree ("recipient_id");--> statement-breakpoint
CREATE INDEX "audience_memberships_org_subscribed_idx" ON "audience_memberships" USING btree ("organisation_id","subscribed_at") WHERE "audience_memberships"."subscribed_at" is not null;--> statement-breakpoint
CREATE INDEX "audience_memberships_org_unsubscribed_idx" ON "audience_memberships" USING btree ("organisation_id","unsubscribed_at") WHERE "audience_memberships"."unsubscribed_at" is not null;--> statement-breakpoint
CREATE INDEX "campaign_recipients_org_human_opened_idx" ON "campaign_recipients" USING btree ("organisation_id","human_opened_at") WHERE "campaign_recipients"."human_opened_at" is not null;--> statement-breakpoint
CREATE INDEX "campaign_recipients_org_human_clicked_idx" ON "campaign_recipients" USING btree ("organisation_id","human_clicked_at") WHERE "campaign_recipients"."human_clicked_at" is not null;--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD CONSTRAINT "campaign_recipients_engagement_counts" CHECK ("campaign_recipients"."open_count" between 0 and 50 and "campaign_recipients"."click_count" between 0 and 100);--> statement-breakpoint
-- Tenant isolation (ADR-0003). Events are written only by app_record_email_event.
--> statement-breakpoint
ALTER TABLE campaign_links ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE campaign_links FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY campaign_links_select ON campaign_links FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY campaign_links_insert ON campaign_links FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
ALTER TABLE email_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE email_events FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY email_events_select ON email_events FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
ALTER TABLE campaign_stats ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE campaign_stats FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY campaign_stats_select ON campaign_stats FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY campaign_stats_insert ON campaign_stats FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY campaign_stats_update ON campaign_stats FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
ALTER TABLE org_daily_stats ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE org_daily_stats FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_daily_stats_select ON org_daily_stats FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY org_daily_stats_insert ON org_daily_stats FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY org_daily_stats_update ON org_daily_stats FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
ALTER TABLE analytics_dirty ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE analytics_dirty FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- ON CONFLICT checks the existing row against the SELECT policy too.
CREATE POLICY analytics_dirty_select ON analytics_dirty FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY analytics_dirty_insert ON analytics_dirty FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
-- Record an open or click from a tracking link (ADR-0012). Tracking requests
-- arrive without a tenant; the caller has verified the signed token, and the
-- recipient must belong to that organisation and campaign. Returns the link's
-- address for a click, '' for an open, and NULL when nothing matches. Opens
-- and clicks beyond the per-recipient caps are not recorded (a replayed link
-- cannot grow the tables without bound). A click also counts as an open:
-- clients that block images still open the email to click.
CREATE OR REPLACE FUNCTION app_record_email_event(
  p_organisation_id uuid,
  p_campaign_id uuid,
  p_recipient_id bigint,
  p_kind text,
  p_link_idx smallint,
  p_agent text,
  p_client text,
  p_device text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  r record;
  v_url text := '';
  v_agent text := p_agent;
  v_person boolean;
BEGIN
  IF p_kind NOT IN ('open', 'click') OR p_agent NOT IN ('person', 'privacy_proxy', 'scanner') THEN
    RETURN NULL;
  END IF;
  SELECT id, sent_at, open_count, click_count INTO r
  FROM campaign_recipients
  WHERE id = p_recipient_id
    AND organisation_id = p_organisation_id
    AND campaign_id = p_campaign_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF p_kind = 'click' THEN
    SELECT url INTO v_url FROM campaign_links
    WHERE organisation_id = p_organisation_id AND campaign_id = p_campaign_id AND idx = p_link_idx;
    IF v_url IS NULL THEN
      RETURN NULL;
    END IF;
    -- Following a link within seconds of sending is almost always a scanner.
    IF v_agent = 'person' AND r.sent_at IS NOT NULL AND now() - r.sent_at < interval '10 seconds' THEN
      v_agent := 'scanner';
    END IF;
    IF r.click_count >= 100 THEN
      RETURN v_url;
    END IF;
  ELSIF r.open_count >= 50 THEN
    RETURN '';
  END IF;
  v_person := v_agent = 'person';
  INSERT INTO email_events (organisation_id, campaign_id, recipient_id, kind, link_idx, agent, client, device)
  VALUES (
    p_organisation_id, p_campaign_id, p_recipient_id, p_kind,
    CASE WHEN p_kind = 'click' THEN p_link_idx END,
    v_agent, left(p_client, 32), left(p_device, 16)
  );
  UPDATE campaign_recipients SET
    open_count = CASE WHEN p_kind = 'open' THEN open_count + 1 ELSE open_count END,
    opened_at = coalesce(opened_at, now()),
    human_opened_at = CASE WHEN v_person THEN coalesce(human_opened_at, now()) ELSE human_opened_at END,
    click_count = CASE WHEN p_kind = 'click' THEN click_count + 1 ELSE click_count END,
    clicked_at = CASE WHEN p_kind = 'click' THEN coalesce(clicked_at, now()) ELSE clicked_at END,
    human_clicked_at = CASE WHEN p_kind = 'click' AND v_person THEN coalesce(human_clicked_at, now()) ELSE human_clicked_at END
  WHERE id = p_recipient_id;
  INSERT INTO analytics_dirty (organisation_id, campaign_id)
  VALUES (p_organisation_id, p_campaign_id)
  ON CONFLICT (campaign_id) DO NOTHING;
  RETURN v_url;
END;
$$;
--> statement-breakpoint
-- Campaigns whose figures changed, taken (deleted) by the analytics rollup.
CREATE OR REPLACE FUNCTION app_take_dirty_campaigns(p_limit integer)
RETURNS TABLE (organisation_id uuid, campaign_id uuid)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  DELETE FROM analytics_dirty d
  WHERE d.campaign_id IN (
    SELECT campaign_id FROM analytics_dirty
    ORDER BY marked_at
    LIMIT least(greatest(p_limit, 1), 1000)
    FOR UPDATE SKIP LOCKED
  )
  RETURNING d.organisation_id, d.campaign_id
$$;
--> statement-breakpoint
-- Campaigns the rollup refreshes on every run: in delivery, recently ended,
-- or started without figures yet. Ids only.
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
    AND (c.status IN ('queued', 'sending', 'paused')
         OR c.completed_at > now() - interval '2 hours'
         OR s.campaign_id IS NULL)
  ORDER BY c.started_at DESC
  LIMIT least(greatest(p_limit, 1), 1000)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_record_email_event(uuid, uuid, bigint, text, smallint, text, text, text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_take_dirty_campaigns(integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_campaigns_for_rollup(integer) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    GRANT EXECUTE ON FUNCTION app_record_email_event(uuid, uuid, bigint, text, smallint, text, text, text) TO mailora_app;
    GRANT EXECUTE ON FUNCTION app_take_dirty_campaigns(integer) TO mailora_app;
    GRANT EXECUTE ON FUNCTION app_campaigns_for_rollup(integer) TO mailora_app;
  END IF;
END
$$;
