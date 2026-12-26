CREATE TABLE "billing_checkouts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organisation_id" uuid NOT NULL,
	"reference" text NOT NULL,
	"plan_key" text NOT NULL,
	"amount_minor" integer NOT NULL,
	"provider" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"failure_reason" text,
	"created_by" uuid,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_checkouts_status" CHECK ("billing_checkouts"."status" in ('pending', 'completed', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "billing_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "billing_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"provider" text NOT NULL,
	"event_key" text NOT NULL,
	"event_type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"organisation_id" uuid,
	"processed_at" timestamp with time zone,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "billing_invoices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organisation_id" uuid NOT NULL,
	"number" text NOT NULL,
	"plan_key" text NOT NULL,
	"plan_name" text NOT NULL,
	"period_start" timestamp with time zone,
	"period_end" timestamp with time zone,
	"total_minor" integer NOT NULL,
	"vat_minor" integer DEFAULT 0 NOT NULL,
	"vat_rate" text DEFAULT '0' NOT NULL,
	"currency" text DEFAULT 'ZAR' NOT NULL,
	"status" text NOT NULL,
	"provider_reference" text,
	"paid_at" timestamp with time zone,
	"seller" jsonb NOT NULL,
	"buyer" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_invoices_status" CHECK ("billing_invoices"."status" in ('paid', 'failed')),
	CONSTRAINT "billing_invoices_total" CHECK ("billing_invoices"."total_minor" >= 0 and "billing_invoices"."vat_minor" >= 0)
);
--> statement-breakpoint
CREATE TABLE "organisation_api_usage" (
	"organisation_id" uuid NOT NULL,
	"period" date NOT NULL,
	"requests" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "organisation_api_usage_organisation_id_period_pk" PRIMARY KEY("organisation_id","period")
);
--> statement-breakpoint
CREATE TABLE "organisation_billing_profiles" (
	"organisation_id" uuid PRIMARY KEY NOT NULL,
	"legal_name" text,
	"address" text,
	"vat_number" text,
	"billing_email" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "organisation_subscriptions" (
	"organisation_id" uuid PRIMARY KEY NOT NULL,
	"plan_key" text NOT NULL,
	"status" text NOT NULL,
	"provider" text NOT NULL,
	"provider_customer_code" text,
	"provider_subscription_code" text,
	"provider_email_token" text,
	"provider_authorization_enc" text,
	"current_period_end" timestamp with time zone,
	"pending_plan_key" text,
	"pending_subscription_code" text,
	"pending_email_token" text,
	"grace_until" timestamp with time zone,
	"checkout_paid_at" timestamp with time zone,
	"change_started_at" timestamp with time zone,
	"last_synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organisation_subscriptions_status" CHECK ("organisation_subscriptions"."status" in ('active', 'non_renewing', 'past_due', 'cancelled')),
	CONSTRAINT "organisation_subscriptions_provider" CHECK ("organisation_subscriptions"."provider" in ('paystack', 'fake', 'manual'))
);
--> statement-breakpoint
CREATE TABLE "organisation_usage" (
	"organisation_id" uuid NOT NULL,
	"period" date NOT NULL,
	"emails_sent" integer DEFAULT 0 NOT NULL,
	"warned" text[] DEFAULT '{}' NOT NULL,
	"notify" text[] DEFAULT '{}' NOT NULL,
	CONSTRAINT "organisation_usage_organisation_id_period_pk" PRIMARY KEY("organisation_id","period")
);
--> statement-breakpoint
CREATE TABLE "plans" (
	"key" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"price_minor" integer NOT NULL,
	"currency" text DEFAULT 'ZAR' NOT NULL,
	"self_serve" boolean DEFAULT true NOT NULL,
	"paystack_plan_code" text,
	"limits" jsonb NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plans_key" CHECK ("plans"."key" ~ '^[a-z][a-z0-9_]{1,30}$'),
	CONSTRAINT "plans_price" CHECK ("plans"."price_minor" >= 0),
	CONSTRAINT "plans_currency" CHECK ("plans"."currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "pause_cause" text;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "plan_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "billing_checkouts" ADD CONSTRAINT "billing_checkouts_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_checkouts" ADD CONSTRAINT "billing_checkouts_plan_key_plans_key_fk" FOREIGN KEY ("plan_key") REFERENCES "public"."plans"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_checkouts" ADD CONSTRAINT "billing_checkouts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_invoices" ADD CONSTRAINT "billing_invoices_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_invoices" ADD CONSTRAINT "billing_invoices_plan_key_plans_key_fk" FOREIGN KEY ("plan_key") REFERENCES "public"."plans"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organisation_api_usage" ADD CONSTRAINT "organisation_api_usage_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organisation_billing_profiles" ADD CONSTRAINT "organisation_billing_profiles_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organisation_subscriptions" ADD CONSTRAINT "organisation_subscriptions_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organisation_subscriptions" ADD CONSTRAINT "organisation_subscriptions_plan_key_plans_key_fk" FOREIGN KEY ("plan_key") REFERENCES "public"."plans"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organisation_subscriptions" ADD CONSTRAINT "organisation_subscriptions_pending_plan_key_plans_key_fk" FOREIGN KEY ("pending_plan_key") REFERENCES "public"."plans"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organisation_usage" ADD CONSTRAINT "organisation_usage_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "billing_checkouts_reference_key" ON "billing_checkouts" USING btree ("reference");--> statement-breakpoint
CREATE INDEX "billing_checkouts_org_idx" ON "billing_checkouts" USING btree ("organisation_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "billing_events_key" ON "billing_events" USING btree ("provider","event_key");--> statement-breakpoint
CREATE INDEX "billing_events_received_idx" ON "billing_events" USING btree ("received_at");--> statement-breakpoint
CREATE INDEX "billing_events_retry_idx" ON "billing_events" USING btree ("next_attempt_at") WHERE processed_at is null and next_attempt_at is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "billing_invoices_number_key" ON "billing_invoices" USING btree ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "billing_invoices_reference_key" ON "billing_invoices" USING btree ("organisation_id","provider_reference");--> statement-breakpoint
CREATE INDEX "billing_invoices_org_idx" ON "billing_invoices" USING btree ("organisation_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "organisation_subscriptions_customer_idx" ON "organisation_subscriptions" USING btree ("provider_customer_code");--> statement-breakpoint
CREATE UNIQUE INDEX "organisation_subscriptions_code_key" ON "organisation_subscriptions" USING btree ("provider","provider_subscription_code") WHERE provider_subscription_code is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "organisation_subscriptions_pending_code_key" ON "organisation_subscriptions" USING btree ("provider","pending_subscription_code") WHERE pending_subscription_code is not null;
-- Hand-written below (ADR-0016).
-- Plans are platform data: the app reads them; migrations and scripts change them.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    REVOKE ALL ON plans FROM mailora_app;
    GRANT SELECT ON plans TO mailora_app;
  END IF;
END
$$;
--> statement-breakpoint
INSERT INTO plans (key, name, price_minor, self_serve, sort_order, limits) VALUES
  ('free', 'Free', 0, true, 0,
   '{"contacts":500,"monthlyEmails":2500,"users":1,"audiences":1,"automations":1,"integrations":0,"monthlyApiRequests":0}'),
  ('starter', 'Starter', 24900, true, 1,
   '{"contacts":2500,"monthlyEmails":25000,"users":3,"audiences":5,"automations":5,"integrations":2,"monthlyApiRequests":50000}'),
  ('professional', 'Professional', 69900, true, 2,
   '{"contacts":10000,"monthlyEmails":100000,"users":10,"audiences":20,"automations":25,"integrations":10,"monthlyApiRequests":500000}'),
  ('business', 'Business', 179900, true, 3,
   '{"contacts":50000,"monthlyEmails":500000,"users":25,"audiences":null,"automations":null,"integrations":35,"monthlyApiRequests":2500000}'),
  ('enterprise', 'Enterprise', 0, false, 4,
   '{"contacts":null,"monthlyEmails":null,"users":null,"audiences":null,"automations":null,"integrations":null,"monthlyApiRequests":null}');
--> statement-breakpoint
ALTER TABLE organisation_subscriptions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE organisation_subscriptions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY organisation_subscriptions_select ON organisation_subscriptions FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY organisation_subscriptions_insert ON organisation_subscriptions FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY organisation_subscriptions_update ON organisation_subscriptions FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
ALTER TABLE organisation_usage ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE organisation_usage FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY organisation_usage_select ON organisation_usage FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY organisation_usage_insert ON organisation_usage FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY organisation_usage_update ON organisation_usage FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
ALTER TABLE organisation_api_usage ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE organisation_api_usage FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY organisation_api_usage_select ON organisation_api_usage FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY organisation_api_usage_insert ON organisation_api_usage FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY organisation_api_usage_update ON organisation_api_usage FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
ALTER TABLE organisation_billing_profiles ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE organisation_billing_profiles FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY organisation_billing_profiles_select ON organisation_billing_profiles FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY organisation_billing_profiles_insert ON organisation_billing_profiles FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY organisation_billing_profiles_update ON organisation_billing_profiles FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
ALTER TABLE billing_checkouts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE billing_checkouts FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY billing_checkouts_select ON billing_checkouts FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY billing_checkouts_insert ON billing_checkouts FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY billing_checkouts_update ON billing_checkouts FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
-- Invoices are never changed or deleted by the app.
ALTER TABLE billing_invoices ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE billing_invoices FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY billing_invoices_select ON billing_invoices FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY billing_invoices_insert ON billing_invoices FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    REVOKE UPDATE, DELETE, TRUNCATE ON billing_invoices FROM mailora_app;
  END IF;
END
$$;
--> statement-breakpoint
-- Webhook events: the organisation is unknown on arrival. No privileges and
-- no policies for the app; only the functions below touch them.
ALTER TABLE billing_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE billing_events FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    REVOKE ALL ON billing_events FROM mailora_app;
  END IF;
END
$$;
--> statement-breakpoint
CREATE SEQUENCE billing_invoice_number_seq;
--> statement-breakpoint
-- Stores an event once; null when it was already stored (a redelivery).
CREATE FUNCTION app_record_billing_event(p_provider text, p_event_key text, p_event_type text, p_payload jsonb)
RETURNS bigint
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  INSERT INTO billing_events (provider, event_key, event_type, payload)
  VALUES (p_provider, left(p_event_key, 300), left(p_event_type, 100), p_payload)
  ON CONFLICT (provider, event_key) DO NOTHING
  RETURNING id
$$;
--> statement-breakpoint
CREATE FUNCTION app_billing_event(p_id bigint)
RETURNS TABLE (provider text, event_type text, payload jsonb, processed_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT e.provider, e.event_type, e.payload, e.processed_at FROM billing_events e WHERE e.id = p_id
$$;
--> statement-breakpoint
CREATE FUNCTION app_finish_billing_event(p_id bigint, p_organisation_id uuid, p_error text)
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  UPDATE billing_events
  SET processed_at = now(), organisation_id = p_organisation_id, error = left(p_error, 500)
  WHERE id = p_id
$$;
--> statement-breakpoint
-- The organisation a checkout reference belongs to.
CREATE FUNCTION app_billing_org_by_reference(p_reference text)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT c.organisation_id FROM billing_checkouts c WHERE c.reference = p_reference
$$;
--> statement-breakpoint
-- The organisation a provider subscription (current or scheduled) belongs
-- to; failing that, by customer. One person's organisations share a customer
-- (Paystack keys customers by email), so several may match: then only those
-- on the plan charged (p_plan_key, when given) count, and the one whose
-- period ends nearest p_at wins (the renewal that is due).
CREATE FUNCTION app_billing_org_by_codes(p_provider text, p_subscription_code text, p_customer_code text, p_plan_key text, p_at timestamptz)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT coalesce(
    (SELECT s.organisation_id FROM organisation_subscriptions s
     WHERE s.provider = p_provider AND p_subscription_code IS NOT NULL
       AND (s.provider_subscription_code = p_subscription_code
            OR s.pending_subscription_code = p_subscription_code)
     LIMIT 1),
    (SELECT s.organisation_id FROM organisation_subscriptions s
     WHERE s.provider = p_provider AND p_customer_code IS NOT NULL
       AND s.provider_customer_code = p_customer_code
       AND (p_plan_key IS NULL OR s.plan_key = p_plan_key OR s.pending_plan_key = p_plan_key)
     ORDER BY abs(extract(epoch FROM coalesce(s.current_period_end, s.created_at) - coalesce(p_at, now()))),
              s.created_at
     LIMIT 1))
$$;
--> statement-breakpoint
-- The organisation holding a provider subscription (current or scheduled), if any.
CREATE FUNCTION app_billing_subscription_holder(p_provider text, p_subscription_code text)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT s.organisation_id FROM organisation_subscriptions s
  WHERE s.provider = p_provider
    AND (s.provider_subscription_code = p_subscription_code
         OR s.pending_subscription_code = p_subscription_code)
  LIMIT 1
$$;
--> statement-breakpoint
-- An event that matched no organisation yet (the checkout may still be
-- finishing): tried again later, until it is a day old.
CREATE FUNCTION app_defer_billing_event(p_id bigint, p_error text, p_delay_seconds integer)
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  UPDATE billing_events
  SET attempts = attempts + 1, error = left(p_error, 500),
      next_attempt_at = now() + make_interval(secs => least(greatest(p_delay_seconds, 1), 86400))
  WHERE id = p_id AND processed_at IS NULL
$$;
--> statement-breakpoint
CREATE FUNCTION app_billing_events_due(p_limit integer)
RETURNS TABLE (id bigint, attempts integer, received_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT e.id, e.attempts, e.received_at FROM billing_events e
  WHERE e.processed_at IS NULL AND e.next_attempt_at <= now()
  ORDER BY e.next_attempt_at
  LIMIT least(greatest(p_limit, 1), 500)
$$;
--> statement-breakpoint
-- Checkouts never paid: failed after p_hours (a payment still arriving later
-- is applied all the same, see completeCheckout).
CREATE FUNCTION app_expire_billing_checkouts(p_hours integer)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  n integer;
BEGIN
  UPDATE billing_checkouts SET status = 'failed', failure_reason = 'expired', completed_at = now()
  WHERE status = 'pending' AND created_at < now() - make_interval(hours => greatest(p_hours, 1));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;
--> statement-breakpoint
CREATE FUNCTION app_next_invoice_number()
RETURNS text
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT 'MLR-' || lpad(nextval('billing_invoice_number_seq')::text, 6, '0')
$$;
--> statement-breakpoint
-- Subscriptions whose state depends on time: a cancellation or downgrade
-- whose period ended, a grace that ran out, a renewal not heard of, or a
-- subscription code not yet known.
CREATE FUNCTION app_billing_subscriptions_due(p_leeway_hours integer, p_limit integer)
RETURNS TABLE (organisation_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT s.organisation_id FROM organisation_subscriptions s
  WHERE (s.status = 'non_renewing' AND s.current_period_end <= now())
     OR (s.status = 'past_due' AND s.grace_until <= now())
     OR (s.pending_plan_key IS NOT NULL AND s.current_period_end <= now())
     OR (s.status = 'active' AND s.provider <> 'manual'
         AND s.current_period_end <= now() - make_interval(hours => greatest(p_leeway_hours, 0)))
     -- Paid, but the provider's subscription is not known yet: look it up.
     OR (s.status IN ('active', 'past_due') AND s.provider <> 'manual'
         AND s.provider_subscription_code IS NULL)
  -- Rows the tick could not settle go to the back, so none starve the rest.
  ORDER BY s.last_synced_at NULLS FIRST, s.organisation_id
  LIMIT least(greatest(p_limit, 1), 500)
$$;
--> statement-breakpoint
-- Campaigns that paused themselves at the monthly email limit.
CREATE FUNCTION app_plan_paused_campaigns(p_limit integer)
RETURNS TABLE (organisation_id uuid, campaign_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT c.organisation_id, c.id FROM campaigns c
  WHERE c.status = 'paused' AND c.pause_cause = 'plan_limit'
  -- Checked ones go to the back, so campaigns still over the limit never
  -- keep others from resuming.
  ORDER BY coalesce(c.plan_checked_at, c.paused_at), c.id
  LIMIT least(greatest(p_limit, 1), 1000)
$$;
--> statement-breakpoint
CREATE FUNCTION app_purge_billing_events(p_days integer, p_batch integer)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  n integer;
BEGIN
  DELETE FROM billing_events WHERE id IN (
    SELECT id FROM billing_events
    WHERE received_at < now() - make_interval(days => greatest(p_days, 1))
    LIMIT least(greatest(p_batch, 1), 10000));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;
--> statement-breakpoint
-- Usage warnings waiting to be emailed, across organisations; taken once.
CREATE FUNCTION app_take_usage_notices(p_limit integer)
RETURNS TABLE (organisation_id uuid, notice text)
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH picked AS (
    SELECT u.organisation_id, u.period, u.notify AS old FROM organisation_usage u
    WHERE u.notify <> '{}'
    ORDER BY u.period, u.organisation_id
    LIMIT least(greatest(p_limit, 1), 500)
    FOR UPDATE SKIP LOCKED
  ), taken AS (
    UPDATE organisation_usage u SET notify = '{}'
    FROM picked p
    WHERE u.organisation_id = p.organisation_id AND u.period = p.period
    RETURNING u.organisation_id, p.old
  )
  SELECT t.organisation_id, n FROM taken t, unnest(t.old) AS n
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_record_billing_event(text, text, text, jsonb) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_billing_event(bigint) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_finish_billing_event(bigint, uuid, text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_billing_org_by_reference(text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_billing_org_by_codes(text, text, text, text, timestamptz) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_billing_subscription_holder(text, text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_defer_billing_event(bigint, text, integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_billing_events_due(integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_expire_billing_checkouts(integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_next_invoice_number() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_billing_subscriptions_due(integer, integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_plan_paused_campaigns(integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_purge_billing_events(integer, integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_take_usage_notices(integer) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    REVOKE ALL ON SEQUENCE billing_invoice_number_seq FROM mailora_app;
    GRANT EXECUTE ON FUNCTION app_record_billing_event(text, text, text, jsonb) TO mailora_app;
    GRANT EXECUTE ON FUNCTION app_billing_event(bigint) TO mailora_app;
    GRANT EXECUTE ON FUNCTION app_finish_billing_event(bigint, uuid, text) TO mailora_app;
    GRANT EXECUTE ON FUNCTION app_billing_org_by_reference(text) TO mailora_app;
    GRANT EXECUTE ON FUNCTION app_billing_org_by_codes(text, text, text, text, timestamptz) TO mailora_app;
    GRANT EXECUTE ON FUNCTION app_billing_subscription_holder(text, text) TO mailora_app;
    GRANT EXECUTE ON FUNCTION app_defer_billing_event(bigint, text, integer) TO mailora_app;
    GRANT EXECUTE ON FUNCTION app_billing_events_due(integer) TO mailora_app;
    GRANT EXECUTE ON FUNCTION app_expire_billing_checkouts(integer) TO mailora_app;
    GRANT EXECUTE ON FUNCTION app_next_invoice_number() TO mailora_app;
    GRANT EXECUTE ON FUNCTION app_billing_subscriptions_due(integer, integer) TO mailora_app;
    GRANT EXECUTE ON FUNCTION app_plan_paused_campaigns(integer) TO mailora_app;
    GRANT EXECUTE ON FUNCTION app_purge_billing_events(integer, integer) TO mailora_app;
    GRANT EXECUTE ON FUNCTION app_take_usage_notices(integer) TO mailora_app;
  END IF;
END
$$;
