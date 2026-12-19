CREATE TABLE "sending_domains" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organisation_id" uuid NOT NULL,
	"domain" text NOT NULL,
	"dkim_selector" text NOT NULL,
	"dkim_public_key" text NOT NULL,
	"dkim_private_key_enc" text NOT NULL,
	"dkim_status" text DEFAULT 'unchecked' NOT NULL,
	"spf_status" text DEFAULT 'unchecked' NOT NULL,
	"spf_detail" text,
	"spf_lookups" smallint,
	"dmarc_status" text DEFAULT 'unchecked' NOT NULL,
	"dmarc_detail" text,
	"provider_status" text DEFAULT 'pending' NOT NULL,
	"provider_detail" text,
	"verified_at" timestamp with time zone,
	"last_checked_at" timestamp with time zone,
	"check_requested_at" timestamp with time zone,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sending_domains_domain_format" CHECK ("sending_domains"."domain" ~ '^[a-z0-9.-]{3,253}$'),
	CONSTRAINT "sending_domains_selector_format" CHECK ("sending_domains"."dkim_selector" ~ '^[a-z0-9-]{1,63}$'),
	CONSTRAINT "sending_domains_dkim_status" CHECK ("sending_domains"."dkim_status" in ('unchecked', 'not_found', 'mismatch', 'verified', 'error')),
	CONSTRAINT "sending_domains_spf_status" CHECK ("sending_domains"."spf_status" in ('unchecked', 'missing', 'ok', 'invalid', 'not_included', 'error')),
	CONSTRAINT "sending_domains_dmarc_status" CHECK ("sending_domains"."dmarc_status" in ('unchecked', 'missing', 'none', 'quarantine', 'reject', 'invalid', 'error')),
	CONSTRAINT "sending_domains_provider_status" CHECK ("sending_domains"."provider_status" in ('pending', 'verified', 'failed', 'not_applicable')),
	CONSTRAINT "sending_domains_spf_lookups" CHECK ("sending_domains"."spf_lookups" is null or "sending_domains"."spf_lookups" between 0 and 100)
);
--> statement-breakpoint
ALTER TABLE "sending_domains" ADD CONSTRAINT "sending_domains_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sending_domains" ADD CONSTRAINT "sending_domains_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sending_domains_org_id_key" ON "sending_domains" USING btree ("organisation_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "sending_domains_org_domain_key" ON "sending_domains" USING btree ("organisation_id","domain");--> statement-breakpoint
CREATE INDEX "sending_domains_domain_idx" ON "sending_domains" USING btree ("domain");--> statement-breakpoint
CREATE INDEX "campaign_recipients_org_sent_idx" ON "campaign_recipients" USING btree ("organisation_id","sent_at") WHERE "campaign_recipients"."sent_at" is not null;--> statement-breakpoint
CREATE INDEX "campaign_recipients_org_bounced_idx" ON "campaign_recipients" USING btree ("organisation_id","bounced_at") WHERE "campaign_recipients"."bounced_at" is not null;--> statement-breakpoint
CREATE INDEX "campaign_recipients_org_complained_idx" ON "campaign_recipients" USING btree ("organisation_id","complained_at") WHERE "campaign_recipients"."complained_at" is not null;--> statement-breakpoint
CREATE INDEX "campaign_recipients_org_unsubscribed_idx" ON "campaign_recipients" USING btree ("organisation_id","unsubscribed_at") WHERE "campaign_recipients"."unsubscribed_at" is not null;--> statement-breakpoint
CREATE INDEX "contacts_org_inactive_status_idx" ON "contacts" USING btree ("organisation_id","email_status") WHERE "contacts"."email_status" <> 'active';--> statement-breakpoint
-- Tenant isolation (ADR-0003).
ALTER TABLE sending_domains ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE sending_domains FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY sending_domains_select ON sending_domains FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY sending_domains_insert ON sending_domains FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY sending_domains_update ON sending_domains FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY sending_domains_delete ON sending_domains FOR DELETE USING (organisation_id = app_current_org_id());
--> statement-breakpoint
-- Domains due a DNS check, for the hourly job (no tenant context). Ids only.
-- New or unverified domains (first week) hourly; the rest every 12 hours.
CREATE OR REPLACE FUNCTION app_sending_domains_due(p_limit integer)
RETURNS TABLE (organisation_id uuid, domain_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT d.organisation_id, d.id
  FROM sending_domains d
  -- Ten minutes' slack: the sweep runs hourly, so a check finished a few
  -- seconds after the last sweep is still due at the next one.
  WHERE d.last_checked_at IS NULL
     OR d.last_checked_at < now() - interval '11 hours 50 minutes'
     OR (d.dkim_status <> 'verified'
         AND d.created_at > now() - interval '7 days'
         AND d.last_checked_at < now() - interval '50 minutes')
  ORDER BY d.last_checked_at NULLS FIRST
  LIMIT least(greatest(p_limit, 1), 1000)
$$;
--> statement-breakpoint
-- Whether another organisation already sends from this exact domain (ready
-- to send). Adding it is refused then: with Amazon SES one identity per
-- domain serves the whole platform. Returns a boolean only.
CREATE OR REPLACE FUNCTION app_sending_domain_taken(p_domain text, p_organisation_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM sending_domains d
    WHERE d.domain = p_domain
      AND d.organisation_id <> p_organisation_id
      AND d.dkim_status = 'verified'
      AND d.provider_status IN ('verified', 'not_applicable')
  )
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_sending_domains_due(integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_sending_domain_taken(text, uuid) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    GRANT EXECUTE ON FUNCTION app_sending_domains_due(integer) TO mailora_app;
    GRANT EXECUTE ON FUNCTION app_sending_domain_taken(text, uuid) TO mailora_app;
  END IF;
END
$$;
