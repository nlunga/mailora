CREATE TABLE "api_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organisation_id" uuid NOT NULL,
	"name" text NOT NULL,
	"prefix" text NOT NULL,
	"key_hash" text NOT NULL,
	"scopes" text[] NOT NULL,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "api_keys_name_length" CHECK (char_length("api_keys"."name") between 1 and 60),
	CONSTRAINT "api_keys_prefix_format" CHECK ("api_keys"."prefix" ~ '^[A-Za-z0-9]{8}$'),
	CONSTRAINT "api_keys_hash_format" CHECK ("api_keys"."key_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "api_keys_scopes" CHECK (cardinality("api_keys"."scopes") between 1 and 4 and "api_keys"."scopes" <@ array['contacts:read','contacts:write','campaigns:read','events:write']::text[])
);
--> statement-breakpoint
CREATE TABLE "api_request_logs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "api_request_logs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"organisation_id" uuid NOT NULL,
	"api_key_id" uuid,
	"method" text NOT NULL,
	"route" text NOT NULL,
	"status" smallint NOT NULL,
	"error_code" text,
	"duration_ms" integer NOT NULL,
	"ip_address" "inet",
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "api_request_logs_route_length" CHECK (char_length("api_request_logs"."route") <= 200),
	CONSTRAINT "api_request_logs_error_length" CHECK (char_length("api_request_logs"."error_code") <= 60)
);
--> statement-breakpoint
CREATE TABLE "commerce_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organisation_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"type" text NOT NULL,
	"external_id" text NOT NULL,
	"currency" text NOT NULL,
	"total_minor" bigint NOT NULL,
	"items" jsonb NOT NULL,
	"url" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attributed_campaign_id" uuid,
	CONSTRAINT "commerce_events_type" CHECK ("commerce_events"."type" in ('order_placed', 'cart_abandoned')),
	CONSTRAINT "commerce_events_currency" CHECK ("commerce_events"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "commerce_events_total" CHECK ("commerce_events"."total_minor" >= 0),
	CONSTRAINT "commerce_events_external_length" CHECK (char_length("commerce_events"."external_id") between 1 and 100)
);
--> statement-breakpoint
CREATE TABLE "webhook_deliveries" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "webhook_deliveries_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"organisation_id" uuid NOT NULL,
	"endpoint_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now(),
	"response_status" smallint,
	"error" text,
	"duration_ms" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"delivered_at" timestamp with time zone,
	CONSTRAINT "webhook_deliveries_status" CHECK ("webhook_deliveries"."status" in ('pending', 'succeeded', 'failed')),
	CONSTRAINT "webhook_deliveries_pending_due" CHECK (("webhook_deliveries"."status" = 'pending') = ("webhook_deliveries"."next_attempt_at" is not null)),
	CONSTRAINT "webhook_deliveries_error_length" CHECK (char_length("webhook_deliveries"."error") <= 300)
);
--> statement-breakpoint
CREATE TABLE "webhook_endpoints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organisation_id" uuid NOT NULL,
	"url" text NOT NULL,
	"description" text,
	"events" text[] NOT NULL,
	"secret_enc" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"disabled_reason" text,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"last_success_at" timestamp with time zone,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "webhook_endpoints_status" CHECK ("webhook_endpoints"."status" in ('active', 'disabled')),
	CONSTRAINT "webhook_endpoints_url_length" CHECK (char_length("webhook_endpoints"."url") between 9 and 2000),
	CONSTRAINT "webhook_endpoints_events" CHECK (cardinality("webhook_endpoints"."events") between 1 and 20)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "api_keys_org_id_key" ON "api_keys" USING btree ("organisation_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "webhook_endpoints_org_id_key" ON "webhook_endpoints" USING btree ("organisation_id","id");--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_request_logs" ADD CONSTRAINT "api_request_logs_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_request_logs" ADD CONSTRAINT "api_request_logs_key_fk" FOREIGN KEY ("organisation_id","api_key_id") REFERENCES "public"."api_keys"("organisation_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_events" ADD CONSTRAINT "commerce_events_contact_fk" FOREIGN KEY ("organisation_id","contact_id") REFERENCES "public"."contacts"("organisation_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_endpoint_fk" FOREIGN KEY ("organisation_id","endpoint_id") REFERENCES "public"."webhook_endpoints"("organisation_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "webhook_endpoints_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "webhook_endpoints_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "api_keys_key_hash_key" ON "api_keys" USING btree ("key_hash");--> statement-breakpoint
CREATE INDEX "api_keys_org_created_idx" ON "api_keys" USING btree ("organisation_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "api_request_logs_org_idx" ON "api_request_logs" USING btree ("organisation_id","id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "api_request_logs_time_idx" ON "api_request_logs" USING btree ("occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_events_org_id_key" ON "commerce_events" USING btree ("organisation_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_events_external_key" ON "commerce_events" USING btree ("organisation_id","type","external_id");--> statement-breakpoint
CREATE INDEX "commerce_events_org_time_idx" ON "commerce_events" USING btree ("organisation_id","type","occurred_at");--> statement-breakpoint
CREATE INDEX "commerce_events_campaign_idx" ON "commerce_events" USING btree ("organisation_id","attributed_campaign_id") WHERE "commerce_events"."attributed_campaign_id" is not null;--> statement-breakpoint
CREATE INDEX "commerce_events_contact_idx" ON "commerce_events" USING btree ("organisation_id","contact_id");--> statement-breakpoint
CREATE INDEX "webhook_deliveries_due_idx" ON "webhook_deliveries" USING btree ("endpoint_id","next_attempt_at","id") WHERE "webhook_deliveries"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "webhook_deliveries_endpoint_idx" ON "webhook_deliveries" USING btree ("endpoint_id","id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "webhook_deliveries_created_idx" ON "webhook_deliveries" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "webhook_endpoints_org_idx" ON "webhook_endpoints" USING btree ("organisation_id","created_at");
--> statement-breakpoint
-- Hand-written below (ADR-0015).
-- An order keeps counting for the organisation if its campaign is deleted.
ALTER TABLE commerce_events ADD CONSTRAINT commerce_events_campaign_fk
  FOREIGN KEY (organisation_id, attributed_campaign_id)
  REFERENCES campaigns (organisation_id, id) ON DELETE SET NULL (attributed_campaign_id);
--> statement-breakpoint
ALTER TABLE api_keys ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE api_keys FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY api_keys_select ON api_keys FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY api_keys_insert ON api_keys FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY api_keys_update ON api_keys FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
ALTER TABLE api_request_logs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE api_request_logs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY api_request_logs_select ON api_request_logs FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY api_request_logs_insert ON api_request_logs FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
ALTER TABLE webhook_endpoints ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE webhook_endpoints FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY webhook_endpoints_select ON webhook_endpoints FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY webhook_endpoints_insert ON webhook_endpoints FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY webhook_endpoints_update ON webhook_endpoints FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY webhook_endpoints_delete ON webhook_endpoints FOR DELETE USING (organisation_id = app_current_org_id());
--> statement-breakpoint
ALTER TABLE webhook_deliveries ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE webhook_deliveries FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY webhook_deliveries_select ON webhook_deliveries FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY webhook_deliveries_insert ON webhook_deliveries FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY webhook_deliveries_update ON webhook_deliveries FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
ALTER TABLE commerce_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE commerce_events FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY commerce_events_select ON commerce_events FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY commerce_events_insert ON commerce_events FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
-- A key's hash to its organisation, id and scopes: live keys of active
-- organisations only. Everything after runs in the tenant's transaction.
CREATE FUNCTION app_api_key_by_hash(p_key_hash text)
RETURNS TABLE (organisation_id uuid, api_key_id uuid, scopes text[])
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT k.organisation_id, k.id, k.scopes
  FROM api_keys k
  JOIN organisations o ON o.id = k.organisation_id
  WHERE k.key_hash = p_key_hash
    AND k.revoked_at IS NULL
    AND (k.expires_at IS NULL OR k.expires_at > now())
    AND o.status = 'active'
$$;
--> statement-breakpoint
-- Due webhook deliveries across organisations, at most 10 per endpoint and
-- per organisation a round, organisations interleaved (as automation runs).
CREATE FUNCTION app_due_webhook_deliveries(p_limit integer)
RETURNS TABLE (organisation_id uuid, delivery_id bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT d.organisation_id, d.id
  FROM (
    SELECT d.organisation_id, d.id, d.next_attempt_at,
           row_number() OVER (PARTITION BY d.organisation_id ORDER BY d.next_attempt_at, d.id) AS turn
    FROM webhook_endpoints e
    CROSS JOIN LATERAL (
      SELECT d.organisation_id, d.id, d.next_attempt_at
      FROM webhook_deliveries d
      WHERE d.endpoint_id = e.id AND d.status = 'pending' AND d.next_attempt_at <= now()
      ORDER BY d.next_attempt_at, d.id
      LIMIT 10
    ) d
    WHERE e.status = 'active'
  ) d
  WHERE d.turn <= 10
  ORDER BY d.turn, d.next_attempt_at, d.id
  LIMIT least(greatest(p_limit, 1), 500)
$$;
--> statement-breakpoint
-- Hourly cleanup: request logs and finished deliveries older than p_days.
CREATE FUNCTION app_purge_integration_logs(p_days integer, p_batch integer)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  n integer;
  total integer := 0;
  cutoff timestamptz := now() - make_interval(days => greatest(p_days, 1));
BEGIN
  DELETE FROM api_request_logs WHERE id IN (
    SELECT id FROM api_request_logs WHERE occurred_at < cutoff
    LIMIT least(greatest(p_batch, 1), 10000));
  GET DIAGNOSTICS n = ROW_COUNT;
  total := total + n;
  DELETE FROM webhook_deliveries WHERE id IN (
    SELECT id FROM webhook_deliveries WHERE created_at < cutoff AND status <> 'pending'
    LIMIT least(greatest(p_batch, 1), 10000));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN total + n;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_api_key_by_hash(text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_due_webhook_deliveries(integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_purge_integration_logs(integer, integer) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    GRANT EXECUTE ON FUNCTION app_api_key_by_hash(text) TO mailora_app;
    GRANT EXECUTE ON FUNCTION app_due_webhook_deliveries(integer) TO mailora_app;
    GRANT EXECUTE ON FUNCTION app_purge_integration_logs(integer, integer) TO mailora_app;
  END IF;
END
$$;
