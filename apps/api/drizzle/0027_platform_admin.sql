CREATE TABLE "admin_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"session_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"absolute_expires_at" timestamp with time zone NOT NULL,
	"ip_address" "inet",
	"user_agent" text
);
--> statement-breakpoint
CREATE TABLE "platform_admins" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"totp_secret" "bytea" NOT NULL,
	"last_totp_step" bigint,
	"code_failures" integer DEFAULT 0 NOT NULL,
	"code_failures_since" timestamp with time zone,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"note" text,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "platform_alert_state" (
	"key" text PRIMARY KEY NOT NULL,
	"last_sent_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform_errors" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "platform_errors_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"source" text NOT NULL,
	"code" text NOT NULL,
	"message" text,
	"route" text,
	"organisation_id" uuid,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid
);
--> statement-breakpoint
CREATE TABLE "worker_heartbeats" (
	"id" text PRIMARY KEY NOT NULL,
	"host" text NOT NULL,
	"pid" integer NOT NULL,
	"version" text,
	"started_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"rss_bytes" bigint DEFAULT 0 NOT NULL,
	"heap_used_bytes" bigint DEFAULT 0 NOT NULL,
	"host_memory_total" bigint DEFAULT 0 NOT NULL,
	"host_memory_free" bigint DEFAULT 0 NOT NULL,
	"load_average" double precision DEFAULT 0 NOT NULL,
	"cpu_count" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "locked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "admin_sessions" ADD CONSTRAINT "admin_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_sessions" ADD CONSTRAINT "admin_sessions_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_admins" ADD CONSTRAINT "platform_admins_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_settings" ADD CONSTRAINT "platform_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "admin_sessions_user_idx" ON "admin_sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "platform_errors_occurred_idx" ON "platform_errors" USING btree ("occurred_at");--> statement-breakpoint
CREATE INDEX "campaign_recipients_sent_at_idx" ON "campaign_recipients" USING btree ("sent_at") WHERE "campaign_recipients"."sent_at" is not null;--> statement-breakpoint
-- Hand-written below (ADR-0017).
-- TOTP codes are checked in the database (HMAC-SHA1), so the secret never
-- leaves the owner role.
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;
--> statement-breakpoint
-- Row-level security with no policy: a stray grant (say, a rerun of a blanket
-- GRANT) still shows the app no rows. Not forced, so the owner-run functions
-- below are unaffected.
ALTER TABLE platform_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_sessions ENABLE ROW LEVEL SECURITY;
-- Admin tables: no privileges for the app; only the functions below.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    REVOKE ALL ON platform_admins, admin_sessions FROM mailora_app;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON platform_settings FROM mailora_app;
    GRANT SELECT ON platform_settings TO mailora_app;
    REVOKE SELECT, UPDATE, DELETE, TRUNCATE ON platform_errors FROM mailora_app;
    GRANT INSERT ON platform_errors TO mailora_app;
    -- The app reads whether a user is locked, but cannot lock or unlock.
    GRANT SELECT (locked_at) ON users TO mailora_app;
    REVOKE UPDATE ON users FROM mailora_app;
    GRANT UPDATE (email, name, password_hash, email_verified_at, updated_at) ON users TO mailora_app;
    -- Suspension is an administrator's decision: the app cannot change it.
    REVOKE UPDATE ON organisations FROM mailora_app;
    GRANT UPDATE (name, slug, updated_at) ON organisations TO mailora_app;
  END IF;
END
$$;
--> statement-breakpoint
-- AUD-023: platform actions are written only by the functions below, never
-- by the app role directly.
DROP POLICY audit_logs_insert ON audit_logs;
--> statement-breakpoint
CREATE POLICY audit_logs_insert ON audit_logs FOR INSERT
  WITH CHECK (is_platform_action = false
              AND (organisation_id IS NULL OR organisation_id = app_current_org_id()));
--> statement-breakpoint
INSERT INTO platform_settings (key, value) VALUES
  ('maintenance', '{"enabled": false, "message": ""}'),
  ('announcement', '{"message": "", "tone": "info"}'),
  ('signups', '{"enabled": true}');
--> statement-breakpoint
-- The admin session behind a token hash, touched (30 minutes idle), or an
-- error. Not callable by the app: only through the functions below.
CREATE FUNCTION admin_session_check(p_token text)
RETURNS admin_sessions
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  s admin_sessions;
BEGIN
  -- The API sets, for the transaction, the ordinary session of the request
  -- (mailora.admin_session) and whether the person acted (mailora.admin_activity
  -- = 'user'), as opposed to a page refreshing itself. A token used with any
  -- other session is refused before anything is touched.
  SELECT a.* INTO s FROM admin_sessions a
  JOIN platform_admins p ON p.user_id = a.user_id AND p.revoked_at IS NULL
  JOIN users u ON u.id = a.user_id AND u.locked_at IS NULL
  JOIN sessions x ON x.id = a.session_id AND x.user_id = a.user_id
    AND x.expires_at > now() AND x.absolute_expires_at > now()
  WHERE a.id = p_token
    AND a.session_id = current_setting('mailora.admin_session', true)
    AND a.expires_at > now() AND a.absolute_expires_at > now();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'admin:SESSION_INVALID' USING ERRCODE = '42501';
  END IF;
  IF current_setting('mailora.admin_activity', true) = 'user' THEN
    UPDATE admin_sessions
    SET last_seen_at = now(), expires_at = least(now() + interval '30 minutes', absolute_expires_at)
    WHERE id = p_token
    RETURNING * INTO s;
  END IF;
  RETURN s;
END
$$;
--> statement-breakpoint
CREATE FUNCTION admin_audit(s admin_sessions, p_org uuid, p_action text, p_target_type text, p_target_id text, p_metadata jsonb)
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  INSERT INTO audit_logs (organisation_id, actor_user_id, action, target_type, target_id, metadata, ip_address, is_platform_action)
  VALUES (p_org, s.user_id, p_action, p_target_type, p_target_id, coalesce(p_metadata, '{}'::jsonb),
          coalesce(nullif(current_setting('mailora.client_ip', true), '')::inet, s.ip_address), true)
$$;
--> statement-breakpoint
-- A platform audit row without an admin session (code entry). Internal.
CREATE FUNCTION admin_audit_user(p_user uuid, p_ip text, p_action text, p_metadata jsonb)
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  INSERT INTO audit_logs (organisation_id, actor_user_id, action, metadata, ip_address, is_platform_action)
  VALUES (NULL, p_user, p_action, coalesce(p_metadata, '{}'::jsonb), nullif(p_ip, '')::inet, true)
$$;
--> statement-breakpoint
-- RFC 4226 HOTP (6 digits) over a counter: the TOTP code of a time step. Internal.
CREATE FUNCTION admin_hotp(p_secret bytea, p_counter bigint)
RETURNS text
LANGUAGE sql
IMMUTABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH h AS (SELECT hmac(int8send(p_counter), p_secret, 'sha1') AS d),
  o AS (SELECT d, get_byte(d, 19) & 15 AS off FROM h)
  SELECT lpad(((((get_byte(d, off) & 127)::bigint << 24) | (get_byte(d, off + 1)::bigint << 16)
               | (get_byte(d, off + 2)::bigint << 8) | get_byte(d, off + 3)::bigint) % 1000000)::text,
              6, '0')
  FROM o
$$;
--> statement-breakpoint
-- Whether a user is an active administrator (the portal shows a code form).
CREATE FUNCTION app_admin_is_admin(p_user uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM platform_admins p JOIN users u ON u.id = p.user_id AND u.locked_at IS NULL
                 WHERE p.user_id = p_user AND p.revoked_at IS NULL)
$$;
--> statement-breakpoint
-- Open an admin session with a code from the authenticator app. The code is
-- checked here (one step of drift either way), so the app role cannot open
-- a session without one. A time step is accepted once (replay), and five
-- wrong codes in 15 minutes refuse even a right one; the admin's row is
-- locked while a code is checked, so parallel guesses are counted too.
-- Outcomes: ok, invalid, used, throttled.
CREATE FUNCTION app_admin_session_open(p_user uuid, p_session_id text, p_token text, p_code text, p_ip text, p_user_agent text)
RETURNS TABLE (outcome text, session_expires_at timestamptz)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  a platform_admins;
  now_step bigint := floor(extract(epoch FROM clock_timestamp()) / 30)::bigint;
  st bigint;
  matched bigint;
  fresh boolean;
  s admin_sessions;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM sessions x WHERE x.id = p_session_id AND x.user_id = p_user
                 AND x.expires_at > now() AND x.absolute_expires_at > now()) THEN
    RAISE EXCEPTION 'admin:SESSION_INVALID' USING ERRCODE = '42501';
  END IF;
  SELECT p.* INTO a FROM platform_admins p
  JOIN users u ON u.id = p.user_id AND u.locked_at IS NULL
  WHERE p.user_id = p_user AND p.revoked_at IS NULL
  FOR UPDATE OF p;
  IF NOT FOUND THEN
    -- Not an administrator: the same answer as a wrong code.
    PERFORM admin_audit_user(p_user, p_ip, 'admin.code_failed', '{}'::jsonb);
    RETURN QUERY SELECT 'invalid'::text, NULL::timestamptz;
    RETURN;
  END IF;
  fresh := a.code_failures_since IS NULL OR a.code_failures_since <= now() - interval '15 minutes';
  IF NOT fresh AND a.code_failures >= 5 THEN
    RETURN QUERY SELECT 'throttled'::text, NULL::timestamptz;
    RETURN;
  END IF;
  IF p_code ~ '^[0-9]{6}$' THEN
    FOR st IN now_step - 1 .. now_step + 1 LOOP
      IF admin_hotp(a.totp_secret, st) = p_code THEN
        matched := st;
      END IF;
    END LOOP;
  END IF;
  IF matched IS NULL OR (a.last_totp_step IS NOT NULL AND matched <= a.last_totp_step) THEN
    UPDATE platform_admins
    SET code_failures = CASE WHEN fresh THEN 1 ELSE code_failures + 1 END,
        code_failures_since = CASE WHEN fresh THEN now() ELSE code_failures_since END
    WHERE user_id = p_user;
    PERFORM admin_audit_user(p_user, p_ip, 'admin.code_failed',
      CASE WHEN matched IS NULL THEN '{}'::jsonb ELSE '{"replayed": true}'::jsonb END);
    RETURN QUERY SELECT CASE WHEN matched IS NULL THEN 'invalid' ELSE 'used' END, NULL::timestamptz;
    RETURN;
  END IF;
  UPDATE platform_admins SET last_totp_step = matched, code_failures = 0, code_failures_since = NULL
  WHERE user_id = p_user;
  DELETE FROM admin_sessions x
  WHERE x.session_id = p_session_id OR x.expires_at < now() - interval '1 day';
  INSERT INTO admin_sessions (id, user_id, session_id, expires_at, absolute_expires_at, ip_address, user_agent)
  VALUES (p_token, p_user, p_session_id, now() + interval '30 minutes', now() + interval '8 hours',
          nullif(p_ip, '')::inet, left(p_user_agent, 512))
  RETURNING * INTO s;
  PERFORM admin_audit(s, NULL, 'admin.signed_in', NULL, NULL, NULL);
  RETURN QUERY SELECT 'ok'::text, s.expires_at;
END
$$;
--> statement-breakpoint
CREATE FUNCTION app_admin_session_touch(p_token text)
RETURNS TABLE (user_id uuid, session_id text, expires_at timestamptz)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  s admin_sessions;
BEGIN
  s := admin_session_check(p_token);
  RETURN QUERY SELECT s.user_id, s.session_id, s.expires_at;
END
$$;
--> statement-breakpoint
CREATE FUNCTION app_admin_session_close(p_token text)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  s admin_sessions;
BEGIN
  SELECT * INTO s FROM admin_sessions WHERE id = p_token;
  IF FOUND THEN
    DELETE FROM admin_sessions WHERE id = p_token;
    PERFORM admin_audit(s, NULL, 'admin.signed_out', NULL, NULL, NULL);
  END IF;
END
$$;
--> statement-breakpoint
-- Platform totals. Contacts are an estimate (the table can be large).
CREATE FUNCTION app_admin_overview(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  s admin_sessions;
  result jsonb;
BEGIN
  s := admin_session_check(p_token);
  SELECT jsonb_build_object(
    'organisations', (SELECT jsonb_build_object(
        'active', count(*) FILTER (WHERE status = 'active'),
        'suspended', count(*) FILTER (WHERE status = 'suspended')) FROM organisations),
    'users', (SELECT jsonb_build_object(
        'total', count(*), 'locked', count(*) FILTER (WHERE locked_at IS NOT NULL),
        'newLast7Days', count(*) FILTER (WHERE created_at > now() - interval '7 days')) FROM users),
    'contactsEstimate', (SELECT greatest(reltuples, 0)::bigint FROM pg_class WHERE oid = 'public.contacts'::regclass),
    'plans', coalesce((SELECT jsonb_object_agg(plan_key, n) FROM (
        SELECT plan_key, count(*) AS n FROM organisation_subscriptions
        WHERE status IN ('active', 'past_due', 'non_renewing') GROUP BY plan_key) x), '{}'::jsonb),
    'pastDue', (SELECT count(*) FROM organisation_subscriptions WHERE status = 'past_due'),
    'errorsLast24h', (SELECT count(*) FROM platform_errors WHERE occurred_at > now() - interval '24 hours')
  ) INTO result;
  RETURN result;
END
$$;
--> statement-breakpoint
CREATE FUNCTION app_admin_organisations(p_token text, p_search text, p_status text, p_after_created timestamptz, p_after_id uuid, p_limit integer)
RETURNS TABLE (id uuid, name text, slug text, status text, created_at timestamptz, plan_key text,
               subscription_status text, members bigint, emails_this_month integer)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  s admin_sessions;
  pat text := '%' || replace(replace(replace(p_search, '\', '\\'), '%', '\%'), '_', '\_') || '%';
BEGIN
  s := admin_session_check(p_token);
  IF p_search IS NOT NULL AND p_after_created IS NULL THEN
    PERFORM admin_audit(s, NULL, 'admin.organisations_searched', NULL, NULL,
      jsonb_build_object('search', left(p_search, 200)));
  END IF;
  RETURN QUERY
  SELECT o.id, o.name, o.slug, o.status::text, o.created_at,
         coalesce(sub.plan_key, 'free'), sub.status,
         (SELECT count(*) FROM memberships m WHERE m.organisation_id = o.id),
         coalesce((SELECT u.emails_sent FROM organisation_usage u WHERE u.organisation_id = o.id
                   AND u.period = date_trunc('month', now() AT TIME ZONE 'utc')::date), 0)
  FROM organisations o
  LEFT JOIN organisation_subscriptions sub ON sub.organisation_id = o.id
  WHERE (p_status IS NULL OR o.status::text = p_status)
    AND (p_search IS NULL OR o.name ILIKE pat ESCAPE '\' OR o.slug ILIKE pat ESCAPE '\'
         OR EXISTS (SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id
                    WHERE m.organisation_id = o.id AND u.email = lower(p_search)))
    AND (p_after_created IS NULL OR (o.created_at, o.id) < (p_after_created, p_after_id))
  ORDER BY o.created_at DESC, o.id DESC
  LIMIT least(greatest(p_limit, 1), 100);
END
$$;
--> statement-breakpoint
-- One organisation's metadata (never contacts, email content or form data).
-- Every view is audited.
CREATE FUNCTION app_admin_organisation(p_token text, p_org uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  s admin_sessions;
  result jsonb;
  month date := date_trunc('month', now() AT TIME ZONE 'utc')::date;
BEGIN
  s := admin_session_check(p_token);
  IF NOT EXISTS (SELECT 1 FROM organisations WHERE id = p_org) THEN
    RAISE EXCEPTION 'admin:NOT_FOUND';
  END IF;
  SELECT jsonb_build_object(
    'organisation', (SELECT jsonb_build_object('id', o.id, 'name', o.name, 'slug', o.slug,
        'status', o.status, 'createdAt', o.created_at) FROM organisations o WHERE o.id = p_org),
    'members', coalesce((SELECT jsonb_agg(jsonb_build_object('userId', u.id, 'name', u.name,
        'email', u.email, 'role', m.role, 'joinedAt', m.created_at,
        'emailVerified', u.email_verified_at IS NOT NULL, 'locked', u.locked_at IS NOT NULL)
        ORDER BY m.created_at) FROM memberships m JOIN users u ON u.id = m.user_id
        WHERE m.organisation_id = p_org), '[]'::jsonb),
    'subscription', (SELECT jsonb_build_object('planKey', x.plan_key, 'status', x.status,
        'provider', x.provider, 'currentPeriodEnd', x.current_period_end,
        'graceUntil', x.grace_until, 'pendingPlanKey', x.pending_plan_key)
        FROM organisation_subscriptions x WHERE x.organisation_id = p_org),
    'usage', jsonb_build_object(
        'contacts', (SELECT count(*) FROM (SELECT 1 FROM contacts c WHERE c.organisation_id = p_org LIMIT 1000001) c),
        'audiences', (SELECT count(*) FROM audiences a WHERE a.organisation_id = p_org),
        'automations', (SELECT count(*) FROM automations a WHERE a.organisation_id = p_org),
        'campaigns', (SELECT count(*) FROM campaigns c WHERE c.organisation_id = p_org),
        'emailsThisMonth', coalesce((SELECT u.emails_sent FROM organisation_usage u
            WHERE u.organisation_id = p_org AND u.period = month), 0),
        'apiRequestsThisMonth', coalesce((SELECT u.requests FROM organisation_api_usage u
            WHERE u.organisation_id = p_org AND u.period = month), 0)),
    'sendingLast30Days', (SELECT jsonb_build_object(
        'sent', count(*),
        'bounced', count(*) FILTER (WHERE r.bounced_at IS NOT NULL),
        'complained', count(*) FILTER (WHERE r.complained_at IS NOT NULL))
        FROM campaign_recipients r WHERE r.organisation_id = p_org AND r.sent_at > now() - interval '30 days'),
    'domains', coalesce((SELECT jsonb_agg(jsonb_build_object('id', d.id, 'domain', d.domain,
        'dkimStatus', d.dkim_status, 'providerStatus', d.provider_status,
        'providerDetail', d.provider_detail, 'createdAt', d.created_at) ORDER BY d.created_at)
        FROM sending_domains d WHERE d.organisation_id = p_org), '[]'::jsonb),
    'invoices', coalesce((SELECT jsonb_agg(jsonb_build_object('number', i.number, 'planName', i.plan_name,
        'totalMinor', i.total_minor, 'status', i.status, 'createdAt', i.created_at) ORDER BY i.created_at DESC)
        FROM (SELECT * FROM billing_invoices b WHERE b.organisation_id = p_org ORDER BY b.created_at DESC LIMIT 5) i),
        '[]'::jsonb)
  ) INTO result;
  PERFORM admin_audit(s, p_org, 'admin.organisation_viewed', 'organisation', p_org::text, NULL);
  RETURN result;
END
$$;
--> statement-breakpoint
CREATE FUNCTION app_admin_set_organisation_status(p_token text, p_org uuid, p_status text, p_reason text)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  s admin_sessions;
  before text;
BEGIN
  s := admin_session_check(p_token);
  IF p_status NOT IN ('active', 'suspended') THEN
    RAISE EXCEPTION 'admin:INVALID_STATUS';
  END IF;
  SELECT status::text INTO before FROM organisations WHERE id = p_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'admin:NOT_FOUND';
  END IF;
  IF before = p_status THEN
    RETURN;
  END IF;
  UPDATE organisations SET status = p_status::organisation_status, updated_at = now() WHERE id = p_org;
  IF p_status = 'active' THEN
    -- Events that fell due while suspended are not sent late (ADR-0017).
    UPDATE webhook_deliveries
    SET status = 'failed', next_attempt_at = NULL,
        error = 'Not sent: the organisation was suspended when this was due.'
    WHERE organisation_id = p_org AND status = 'pending' AND next_attempt_at <= now();
  END IF;
  PERFORM admin_audit(s, p_org,
    CASE WHEN p_status = 'suspended' THEN 'admin.organisation_suspended' ELSE 'admin.organisation_reactivated' END,
    'organisation', p_org::text, jsonb_build_object('reason', left(p_reason, 500)));
END
$$;
--> statement-breakpoint
-- A plan arranged by hand (`manual`), or back to Free. Refused while a
-- payment provider subscription is live: cancel that first.
CREATE FUNCTION app_admin_assign_plan(p_token text, p_org uuid, p_plan text, p_reason text)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  s admin_sessions;
  sub organisation_subscriptions;
BEGIN
  s := admin_session_check(p_token);
  IF NOT EXISTS (SELECT 1 FROM organisations WHERE id = p_org) THEN
    RAISE EXCEPTION 'admin:NOT_FOUND';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM plans WHERE key = p_plan) THEN
    RAISE EXCEPTION 'admin:PLAN_NOT_FOUND';
  END IF;
  SELECT * INTO sub FROM organisation_subscriptions WHERE organisation_id = p_org FOR UPDATE;
  IF FOUND AND sub.provider <> 'manual' AND (sub.status IN ('active', 'past_due')
      OR (sub.status = 'non_renewing' AND sub.current_period_end > now())) THEN
    RAISE EXCEPTION 'admin:PROVIDER_SUBSCRIPTION_LIVE';
  END IF;
  IF p_plan = 'free' THEN
    DELETE FROM organisation_subscriptions WHERE organisation_id = p_org;
  ELSE
    INSERT INTO organisation_subscriptions (organisation_id, plan_key, status, provider)
    VALUES (p_org, p_plan, 'active', 'manual')
    ON CONFLICT (organisation_id) DO UPDATE SET
      plan_key = excluded.plan_key, status = 'active', provider = 'manual',
      provider_customer_code = NULL, provider_subscription_code = NULL, provider_email_token = NULL,
      provider_authorization_enc = NULL, current_period_end = NULL, grace_until = NULL,
      pending_plan_key = NULL, pending_subscription_code = NULL, pending_email_token = NULL,
      checkout_paid_at = NULL, updated_at = now();
  END IF;
  PERFORM admin_audit(s, p_org, 'admin.plan_assigned', 'organisation', p_org::text,
    jsonb_build_object('from', coalesce(sub.plan_key, 'free'), 'to', p_plan, 'reason', left(p_reason, 500)));
END
$$;
--> statement-breakpoint
CREATE FUNCTION app_admin_users(p_token text, p_search text, p_after_created timestamptz, p_after_id uuid, p_limit integer)
RETURNS TABLE (id uuid, name text, email text, email_verified boolean, locked boolean, created_at timestamptz,
               organisations bigint, last_seen_at timestamptz, is_admin boolean)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  s admin_sessions;
  pat text := '%' || replace(replace(replace(p_search, '\', '\\'), '%', '\%'), '_', '\_') || '%';
BEGIN
  s := admin_session_check(p_token);
  -- Each list of people is audited (first page), with what was searched for.
  IF p_after_created IS NULL THEN
    PERFORM admin_audit(s, NULL, 'admin.users_viewed', NULL, NULL,
      CASE WHEN p_search IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('search', left(p_search, 200)) END);
  END IF;
  RETURN QUERY
  SELECT u.id, u.name, u.email, u.email_verified_at IS NOT NULL, u.locked_at IS NOT NULL, u.created_at,
         (SELECT count(*) FROM memberships m WHERE m.user_id = u.id),
         (SELECT max(x.last_seen_at) FROM sessions x WHERE x.user_id = u.id),
         EXISTS (SELECT 1 FROM platform_admins p WHERE p.user_id = u.id AND p.revoked_at IS NULL)
  FROM users u
  WHERE (p_search IS NULL OR u.email ILIKE pat ESCAPE '\' OR u.name ILIKE pat ESCAPE '\')
    AND (p_after_created IS NULL OR (u.created_at, u.id) < (p_after_created, p_after_id))
  ORDER BY u.created_at DESC, u.id DESC
  LIMIT least(greatest(p_limit, 1), 100);
END
$$;
--> statement-breakpoint
-- Lock (signs the user out everywhere) or unlock. An administrator cannot
-- lock themselves or another active administrator (use the CLI to revoke).
CREATE FUNCTION app_admin_set_user_lock(p_token text, p_user uuid, p_locked boolean, p_reason text)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  s admin_sessions;
BEGIN
  s := admin_session_check(p_token);
  IF NOT EXISTS (SELECT 1 FROM users WHERE id = p_user) THEN
    RAISE EXCEPTION 'admin:NOT_FOUND';
  END IF;
  IF p_locked AND (p_user = s.user_id OR EXISTS (
      SELECT 1 FROM platform_admins p WHERE p.user_id = p_user AND p.revoked_at IS NULL)) THEN
    RAISE EXCEPTION 'admin:CANNOT_LOCK_ADMIN';
  END IF;
  UPDATE users SET locked_at = CASE WHEN p_locked THEN coalesce(locked_at, now()) END, updated_at = now()
  WHERE id = p_user;
  IF p_locked THEN
    DELETE FROM sessions WHERE user_id = p_user;
  END IF;
  PERFORM admin_audit(s, NULL, CASE WHEN p_locked THEN 'admin.user_locked' ELSE 'admin.user_unlocked' END,
    'user', p_user::text, jsonb_build_object('reason', left(p_reason, 500)));
END
$$;
--> statement-breakpoint
CREATE FUNCTION app_admin_end_user_sessions(p_token text, p_user uuid, p_reason text)
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  s admin_sessions;
  n integer;
BEGIN
  s := admin_session_check(p_token);
  IF p_user = s.user_id THEN
    RAISE EXCEPTION 'admin:CANNOT_END_OWN_SESSIONS';
  END IF;
  DELETE FROM sessions WHERE user_id = p_user;
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM admin_audit(s, NULL, 'admin.user_signed_out', 'user', p_user::text,
    jsonb_build_object('sessions', n, 'reason', left(p_reason, 500)));
  RETURN n;
END
$$;
--> statement-breakpoint
-- Plan settings. A new price clears the Paystack plan code: run the plan
-- sync script to create a plan at the new price (subscribers keep theirs).
CREATE FUNCTION app_admin_update_plan(p_token text, p_key text, p_name text, p_price_minor integer, p_self_serve boolean, p_limits jsonb, p_reason text)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  s admin_sessions;
  before plans;
BEGIN
  s := admin_session_check(p_token);
  SELECT * INTO before FROM plans WHERE key = p_key FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'admin:PLAN_NOT_FOUND';
  END IF;
  IF p_key = 'free' AND p_price_minor <> 0 THEN
    RAISE EXCEPTION 'admin:FREE_PLAN_IS_FREE';
  END IF;
  UPDATE plans SET name = left(p_name, 60), price_minor = p_price_minor, self_serve = p_self_serve,
    limits = p_limits,
    paystack_plan_code = CASE WHEN p_price_minor = before.price_minor THEN paystack_plan_code END,
    updated_at = now()
  WHERE key = p_key;
  PERFORM admin_audit(s, NULL, 'admin.plan_updated', 'plan', p_key, jsonb_build_object(
    'before', jsonb_build_object('name', before.name, 'priceMinor', before.price_minor,
                                 'selfServe', before.self_serve, 'limits', before.limits),
    'after', jsonb_build_object('name', p_name, 'priceMinor', p_price_minor,
                                'selfServe', p_self_serve, 'limits', p_limits),
    'reason', left(p_reason, 500)));
END
$$;
--> statement-breakpoint
CREATE FUNCTION app_admin_update_setting(p_token text, p_key text, p_value jsonb, p_reason text)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  s admin_sessions;
  before jsonb;
BEGIN
  s := admin_session_check(p_token);
  SELECT value INTO before FROM platform_settings WHERE key = p_key FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'admin:SETTING_NOT_FOUND';
  END IF;
  UPDATE platform_settings SET value = p_value, updated_at = now(), updated_by = s.user_id WHERE key = p_key;
  PERFORM admin_audit(s, NULL, 'admin.setting_changed', 'setting', p_key,
    jsonb_build_object('before', before, 'after', p_value, 'reason', left(p_reason, 500)));
END
$$;
--> statement-breakpoint
CREATE FUNCTION app_admin_audit(p_token text, p_org uuid, p_platform_only boolean, p_before bigint, p_limit integer)
RETURNS TABLE (id bigint, organisation_id uuid, organisation_name text, actor_email text, action text,
               target_type text, target_id text, metadata jsonb, ip_address text, is_platform_action boolean,
               created_at timestamptz)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  s admin_sessions;
BEGIN
  s := admin_session_check(p_token);
  RETURN QUERY
  SELECT a.id, a.organisation_id, o.name, u.email, a.action, a.target_type, a.target_id, a.metadata,
         host(a.ip_address), a.is_platform_action, a.created_at
  FROM audit_logs a
  LEFT JOIN organisations o ON o.id = a.organisation_id
  LEFT JOIN users u ON u.id = a.actor_user_id
  WHERE (p_org IS NULL OR a.organisation_id = p_org)
    AND (NOT p_platform_only OR a.is_platform_action)
    AND (p_before IS NULL OR a.id < p_before)
  ORDER BY a.id DESC
  LIMIT least(greatest(p_limit, 1), 200);
  -- Audited after the read, so the reader's own view is not the first row.
  IF p_before IS NULL THEN
    PERFORM admin_audit(s, p_org, 'admin.audit_viewed', NULL, NULL,
      jsonb_build_object('platformOnly', p_platform_only));
  END IF;
END
$$;
--> statement-breakpoint
CREATE FUNCTION app_admin_errors(p_token text, p_limit integer)
RETURNS TABLE (id bigint, source text, code text, message text, route text, organisation_id uuid, occurred_at timestamptz)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  s admin_sessions;
BEGIN
  s := admin_session_check(p_token);
  RETURN QUERY
  SELECT e.id, e.source, e.code, e.message, e.route, e.organisation_id, e.occurred_at
  FROM platform_errors e ORDER BY e.id DESC LIMIT least(greatest(p_limit, 1), 200);
END
$$;
--> statement-breakpoint
-- Sending across the platform: the last 24 hours by hour, and what is
-- sending now.
CREATE FUNCTION app_admin_sending(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  s admin_sessions;
  result jsonb;
BEGIN
  s := admin_session_check(p_token);
  SELECT jsonb_build_object(
    'hourly', coalesce((SELECT jsonb_agg(jsonb_build_object('hour', h.hour, 'sent', h.sent)
        ORDER BY h.hour) FROM (
          SELECT date_trunc('hour', r.sent_at) AS hour, count(*) AS sent
          FROM campaign_recipients r WHERE r.sent_at > now() - interval '24 hours'
          GROUP BY 1) h), '[]'::jsonb),
    'last24h', (SELECT jsonb_build_object(
        'sent', count(*),
        'bounced', count(*) FILTER (WHERE r.bounced_at IS NOT NULL),
        'complained', count(*) FILTER (WHERE r.complained_at IS NOT NULL))
        FROM campaign_recipients r WHERE r.sent_at > now() - interval '24 hours'),
    'sendingNow', coalesce((SELECT jsonb_agg(jsonb_build_object('organisationId', c.organisation_id,
        'organisationName', o.name, 'campaignId', c.id, 'status', c.status,
        'pauseCause', c.pause_cause) ORDER BY c.updated_at DESC)
        FROM (SELECT * FROM campaigns c WHERE c.status IN ('sending', 'paused', 'queued')
              ORDER BY c.updated_at DESC LIMIT 50) c
        JOIN organisations o ON o.id = c.organisation_id), '[]'::jsonb)
  ) INTO result;
  RETURN result;
END
$$;
--> statement-breakpoint
-- AUD-173: release a sending domain that does not verify, so another
-- organisation can use it. Refused while its DKIM record verifies, and for 30
-- days after it last did (a DNS failure must not cost a sender its domain);
-- the provider's status is not trusted (it is not_applicable over SMTP). Returns what the provider identity removal needs.
CREATE FUNCTION app_admin_release_domain(p_token text, p_org uuid, p_domain_id uuid, p_reason text)
RETURNS TABLE (domain text, selector text)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  s admin_sessions;
  d sending_domains;
BEGIN
  s := admin_session_check(p_token);
  SELECT * INTO d FROM sending_domains x WHERE x.organisation_id = p_org AND x.id = p_domain_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'admin:NOT_FOUND';
  END IF;
  IF d.dkim_status = 'verified' OR d.verified_at > now() - interval '30 days' THEN
    RAISE EXCEPTION 'admin:DOMAIN_VERIFIED';
  END IF;
  DELETE FROM sending_domains x WHERE x.id = d.id;
  PERFORM admin_audit(s, p_org, 'admin.domain_released', 'sending_domain', d.id::text,
    jsonb_build_object('domain', d.domain, 'reason', left(p_reason, 500)));
  RETURN QUERY SELECT d.domain, d.dkim_selector;
END
$$;
--> statement-breakpoint
-- Who gets resource warnings: active, verified, unlocked administrators.
CREATE FUNCTION app_platform_admin_recipients()
RETURNS TABLE (user_id uuid, email text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT u.id, u.email FROM platform_admins p JOIN users u ON u.id = p.user_id
  WHERE p.revoked_at IS NULL AND u.locked_at IS NULL AND u.email_verified_at IS NOT NULL
  ORDER BY u.email
$$;
--> statement-breakpoint
-- Server errors recorded in the last p_minutes (for resource warnings).
CREATE FUNCTION app_platform_error_count(p_minutes integer)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT count(*) FROM platform_errors WHERE occurred_at > now() - make_interval(mins => greatest(p_minutes, 1))
$$;
--> statement-breakpoint
-- Messages handed to the provider in the last p_minutes, and how many of
-- them bounced or drew a complaint so far: counts only.
CREATE FUNCTION app_platform_sending_health(p_minutes integer)
RETURNS TABLE (sent bigint, bounced bigint, complained bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT count(*), count(*) FILTER (WHERE bounced_at IS NOT NULL AND bounce_type = 'hard'),
         count(*) FILTER (WHERE complained_at IS NOT NULL)
  FROM campaign_recipients
  WHERE sent_at > now() - make_interval(mins => greatest(p_minutes, 1))
$$;
--> statement-breakpoint
CREATE FUNCTION app_purge_platform(p_error_days integer)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  n integer;
  m integer;
BEGIN
  DELETE FROM platform_errors WHERE occurred_at < now() - make_interval(days => greatest(p_error_days, 1));
  GET DIAGNOSTICS n = ROW_COUNT;
  DELETE FROM admin_sessions WHERE expires_at < now() OR absolute_expires_at < now();
  GET DIAGNOSTICS m = ROW_COUNT;
  DELETE FROM worker_heartbeats WHERE last_seen_at < now() - interval '1 day';
  RETURN n + m;
END
$$;
--> statement-breakpoint
-- A suspended organisation's automations and outbound webhooks wait
-- (ADR-0017): leave them out of the work the ticks pick up.
CREATE OR REPLACE FUNCTION public.app_due_automation_runs(p_limit integer)
 RETURNS TABLE(organisation_id uuid, run_id bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT d.organisation_id, d.id
  FROM (
    SELECT r.organisation_id, r.id, r.wake_at,
           row_number() OVER (PARTITION BY r.organisation_id ORDER BY r.wake_at, r.id) AS turn
    FROM automations a
    JOIN organisations o ON o.id = a.organisation_id AND o.status = 'active'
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
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.app_due_webhook_deliveries(p_limit integer)
 RETURNS TABLE(organisation_id uuid, delivery_id bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT d.organisation_id, d.id
  FROM (
    SELECT d.organisation_id, d.id, d.next_attempt_at,
           row_number() OVER (PARTITION BY d.organisation_id ORDER BY d.next_attempt_at, d.id) AS turn
    FROM webhook_endpoints e
    JOIN organisations o ON o.id = e.organisation_id AND o.status = 'active'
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
$function$;
--> statement-breakpoint
-- Internal: callable only by the functions above (they run as the owner).
-- Default privileges grant new functions to the app role, so revoke that too.
REVOKE ALL ON FUNCTION admin_session_check(text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION admin_audit(admin_sessions, uuid, text, text, text, jsonb) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION admin_audit_user(uuid, text, text, jsonb) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION admin_hotp(bytea, bigint) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    REVOKE ALL ON FUNCTION admin_session_check(text) FROM mailora_app;
    REVOKE ALL ON FUNCTION admin_audit(admin_sessions, uuid, text, text, text, jsonb) FROM mailora_app;
    REVOKE ALL ON FUNCTION admin_audit_user(uuid, text, text, jsonb) FROM mailora_app;
    REVOKE ALL ON FUNCTION admin_hotp(bytea, bigint) FROM mailora_app;
  END IF;
END
$$;
--> statement-breakpoint
DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app_admin_is_admin(uuid)',
    'app_admin_session_open(uuid, text, text, text, text, text)',
    'app_admin_session_touch(text)',
    'app_admin_session_close(text)',
    'app_admin_overview(text)',
    'app_admin_organisations(text, text, text, timestamptz, uuid, integer)',
    'app_admin_organisation(text, uuid)',
    'app_admin_set_organisation_status(text, uuid, text, text)',
    'app_admin_assign_plan(text, uuid, text, text)',
    'app_admin_users(text, text, timestamptz, uuid, integer)',
    'app_admin_set_user_lock(text, uuid, boolean, text)',
    'app_admin_end_user_sessions(text, uuid, text)',
    'app_admin_update_plan(text, text, text, integer, boolean, jsonb, text)',
    'app_admin_update_setting(text, text, jsonb, text)',
    'app_admin_audit(text, uuid, boolean, bigint, integer)',
    'app_admin_errors(text, integer)',
    'app_admin_sending(text)',
    'app_admin_release_domain(text, uuid, uuid, text)',
    'app_platform_admin_recipients()',
    'app_platform_error_count(integer)',
    'app_platform_sending_health(integer)',
    'app_purge_platform(integer)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO mailora_app', f);
    END IF;
  END LOOP;
END
$$;
