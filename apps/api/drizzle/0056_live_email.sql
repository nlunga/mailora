CREATE TABLE "live_email_windows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"opened_by" uuid,
	"reason" text NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	"closed_by" uuid,
	"sent_count" integer DEFAULT 0 NOT NULL,
	"failed_count" integer DEFAULT 0 NOT NULL,
	"last_failure" text,
	CONSTRAINT "live_email_windows_length" CHECK ("live_email_windows"."expires_at" > "live_email_windows"."opened_at" and "live_email_windows"."expires_at" <= "live_email_windows"."opened_at" + interval '24 hours')
);
--> statement-breakpoint
ALTER TABLE "live_email_windows" ADD CONSTRAINT "live_email_windows_opened_by_users_id_fk" FOREIGN KEY ("opened_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "live_email_windows" ADD CONSTRAINT "live_email_windows_closed_by_users_id_fk" FOREIGN KEY ("closed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "live_email_windows_expires_idx" ON "live_email_windows" USING btree ("expires_at");--> statement-breakpoint
-- Real email from a staging server (ADR-0038). As with the other admin tables,
-- row-level security without a policy, and no privilege for the app role.
ALTER TABLE live_email_windows ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Checks an administrator's authenticator code outside sign-in, by the same
-- rules as app_admin_session_open: one step of drift, a time step accepted
-- once, five wrong codes in 15 minutes (counted together with sign-in's).
-- Internal. Outcomes: ok, invalid, used, throttled.
CREATE FUNCTION admin_code_check(s admin_sessions, p_code text)
RETURNS text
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
BEGIN
  SELECT p.* INTO a FROM platform_admins p
  WHERE p.user_id = s.user_id AND p.revoked_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'invalid';
  END IF;
  fresh := a.code_failures_since IS NULL OR a.code_failures_since <= now() - interval '15 minutes';
  IF NOT fresh AND a.code_failures >= 5 THEN
    RETURN 'throttled';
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
    WHERE user_id = s.user_id;
    PERFORM admin_audit(s, NULL, 'admin.code_failed', NULL, NULL,
      CASE WHEN matched IS NULL THEN '{}'::jsonb ELSE '{"replayed": true}'::jsonb END);
    RETURN CASE WHEN matched IS NULL THEN 'invalid' ELSE 'used' END;
  END IF;
  UPDATE platform_admins SET last_totp_step = matched, code_failures = 0, code_failures_since = NULL
  WHERE user_id = s.user_id;
  RETURN 'ok';
END
$$;
--> statement-breakpoint
-- Turns real email on for a while. One window at a time and no way to extend
-- it: the table also refuses more than 24 hours.
CREATE FUNCTION app_admin_live_email_open(p_token text, p_code text, p_minutes integer, p_reason text)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  s admin_sessions;
  outcome text;
  w live_email_windows;
BEGIN
  s := admin_session_check(p_token);
  IF p_minutes IS NULL OR p_minutes NOT BETWEEN 1 AND 1440 THEN
    RAISE EXCEPTION 'admin:INVALID_MINUTES';
  END IF;
  -- Two administrators at once: the second sees the first one's window.
  PERFORM pg_advisory_xact_lock(hashtext('mailora.live_email'));
  IF EXISTS (SELECT 1 FROM live_email_windows x WHERE x.closed_at IS NULL AND x.expires_at > clock_timestamp()) THEN
    RAISE EXCEPTION 'admin:LIVE_EMAIL_ON';
  END IF;
  outcome := admin_code_check(s, p_code);
  IF outcome <> 'ok' THEN
    -- Returned, not raised, so the wrong code stays counted.
    RETURN outcome;
  END IF;
  INSERT INTO live_email_windows (opened_by, reason, expires_at)
  VALUES (s.user_id, left(p_reason, 500), now() + make_interval(mins => p_minutes))
  RETURNING * INTO w;
  PERFORM admin_audit(s, NULL, 'admin.live_email_on', 'live_email', w.id::text,
    jsonb_build_object('minutes', p_minutes, 'expires_at', w.expires_at, 'reason', w.reason));
  RETURN 'ok';
END
$$;
--> statement-breakpoint
-- Turns it off at once. Nothing to do when it is off already.
CREATE FUNCTION app_admin_live_email_close(p_token text)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  s admin_sessions;
  w live_email_windows;
BEGIN
  s := admin_session_check(p_token);
  -- Waits for a window being opened at this moment, so that one closes too.
  PERFORM pg_advisory_xact_lock(hashtext('mailora.live_email'));
  FOR w IN
    UPDATE live_email_windows x SET closed_at = clock_timestamp(), closed_by = s.user_id
    WHERE x.closed_at IS NULL AND x.expires_at > clock_timestamp()
    RETURNING *
  LOOP
    PERFORM admin_audit(s, NULL, 'admin.live_email_off', 'live_email', w.id::text,
      jsonb_build_object('sent', w.sent_count, 'failed', w.failed_count));
  END LOOP;
END
$$;
--> statement-breakpoint
CREATE FUNCTION app_admin_live_email(p_token text)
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
    'active', w.closed_at IS NULL AND w.expires_at > clock_timestamp(),
    'window', jsonb_build_object(
      'openedAt', w.opened_at, 'expiresAt', w.expires_at, 'closedAt', w.closed_at,
      'openedBy', u.email, 'reason', w.reason, 'sent', w.sent_count, 'failed', w.failed_count,
      'lastFailure', w.last_failure))
  INTO result
  FROM live_email_windows w LEFT JOIN users u ON u.id = w.opened_by
  ORDER BY w.opened_at DESC LIMIT 1;
  RETURN coalesce(result, '{"active": false, "window": null}'::jsonb);
END
$$;
--> statement-breakpoint
-- The open window, or null. The worker asks before every message.
CREATE FUNCTION app_live_email_window()
RETURNS uuid
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT w.id FROM live_email_windows w
  WHERE w.closed_at IS NULL AND w.expires_at > clock_timestamp()
  ORDER BY w.opened_at DESC LIMIT 1
$$;
--> statement-breakpoint
-- Counts one real copy: p_failure is null when the relay took it.
CREATE FUNCTION app_live_email_result(p_window uuid, p_failure text)
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  UPDATE live_email_windows
  SET sent_count = sent_count + (p_failure IS NULL)::integer,
      failed_count = failed_count + (p_failure IS NOT NULL)::integer,
      last_failure = coalesce(left(p_failure, 60), last_failure)
  WHERE id = p_window
$$;
--> statement-breakpoint
DO $$
DECLARE
  f text;
  app boolean := EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app');
BEGIN
  REVOKE ALL ON FUNCTION admin_code_check(admin_sessions, text) FROM PUBLIC;
  IF app THEN
    REVOKE ALL ON live_email_windows FROM mailora_app;
    REVOKE ALL ON FUNCTION admin_code_check(admin_sessions, text) FROM mailora_app;
  END IF;
  FOREACH f IN ARRAY ARRAY[
    'app_admin_live_email_open(text, text, integer, text)',
    'app_admin_live_email_close(text)',
    'app_admin_live_email(text)',
    'app_live_email_window()',
    'app_live_email_result(uuid, text)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    IF app THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO mailora_app', f);
    END IF;
  END LOOP;
END
$$;
