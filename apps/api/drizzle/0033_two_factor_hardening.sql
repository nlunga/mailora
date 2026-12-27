-- Slice 22b, after the independent review (ADR-0020):
-- * the wrong-code limit escalates: from the third time it trips in 24 hours
--   the wait is an hour, and each trip is audited (the app emails the user);
-- * a recovery code is still accepted while code checks are paused (50 bits
--   cannot be guessed), so someone who knows the password cannot lock the
--   owner out;
-- * a password reset clears the limit and pending sign-in challenges; turning
--   it off deletes the challenges too;
-- * an administrator cannot reset administrators (or themselves), nor a user
--   who does not have it on.
ALTER TABLE "user_mfa" ADD COLUMN "lockouts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "user_mfa" ADD COLUMN "lockouts_since" timestamp with time zone;--> statement-breakpoint
CREATE OR REPLACE FUNCTION mfa_code_check(p_user uuid, p_code text, p_confirmed boolean, p_ip text)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  m user_mfa;
  now_step bigint := floor(extract(epoch FROM clock_timestamp()) / 30)::bigint;
  st bigint;
  matched bigint;
  fresh boolean;
  throttled boolean;
  recent integer;
  failures integer;
  code text := upper(regexp_replace(coalesce(p_code, ''), '[[:space:]-]', '', 'g'));
  used_id uuid;
BEGIN
  SELECT * INTO m FROM user_mfa
  WHERE user_id = p_user AND (confirmed_at IS NOT NULL) = p_confirmed
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'none';
  END IF;
  recent := CASE WHEN m.lockouts_since > now() - interval '24 hours' THEN m.lockouts ELSE 0 END;
  fresh := m.code_failures_since IS NULL OR m.code_failures_since <= now() -
    CASE WHEN recent >= 3 THEN interval '1 hour' ELSE interval '15 minutes' END;
  throttled := NOT fresh AND m.code_failures >= 5;
  IF code ~ '^[0-9]{6}$' THEN
    IF throttled THEN
      RETURN 'throttled';
    END IF;
    FOR st IN now_step - 1 .. now_step + 1 LOOP
      IF admin_hotp(m.totp_secret, st) = code THEN
        matched := st;
      END IF;
    END LOOP;
    IF matched IS NOT NULL AND (m.last_totp_step IS NULL OR matched > m.last_totp_step) THEN
      UPDATE user_mfa SET last_totp_step = matched, code_failures = 0, code_failures_since = NULL
      WHERE user_id = p_user;
      RETURN 'ok';
    END IF;
  ELSIF p_confirmed AND code ~ '^[A-Z2-7]{10}$' THEN
    UPDATE user_recovery_codes SET used_at = now()
    WHERE id = (SELECT id FROM user_recovery_codes
                WHERE user_id = p_user AND used_at IS NULL
                  AND code_hash = encode(sha256(convert_to(code, 'UTF8')), 'hex')
                LIMIT 1)
    RETURNING id INTO used_id;
    IF used_id IS NOT NULL THEN
      UPDATE user_mfa SET code_failures = 0, code_failures_since = NULL WHERE user_id = p_user;
      PERFORM mfa_audit(p_user, p_ip, 'auth.mfa_recovery_used', '{}'::jsonb);
      RETURN 'recovery';
    END IF;
    IF throttled THEN
      RETURN 'throttled';
    END IF;
  ELSIF throttled THEN
    RETURN 'throttled';
  END IF;
  failures := CASE WHEN fresh THEN 1 ELSE m.code_failures + 1 END;
  UPDATE user_mfa
  SET code_failures = failures,
      code_failures_since = CASE WHEN fresh THEN now() ELSE code_failures_since END,
      lockouts = CASE WHEN failures = 5 THEN recent + 1 ELSE lockouts END,
      lockouts_since = CASE WHEN failures = 5 AND recent = 0 THEN now() ELSE lockouts_since END
  WHERE user_id = p_user;
  PERFORM mfa_audit(p_user, p_ip, 'auth.mfa_failed',
    CASE WHEN matched IS NULL THEN '{}'::jsonb ELSE '{"replayed": true}'::jsonb END);
  IF failures = 5 THEN
    PERFORM mfa_audit(p_user, p_ip, 'auth.mfa_throttled', jsonb_build_object('lockouts', recent + 1));
    RETURN 'tripped';
  END IF;
  RETURN CASE WHEN matched IS NULL THEN 'invalid' ELSE 'used' END;
END
$$;
--> statement-breakpoint
-- Seconds until code checks resume (0 when they are not paused).
CREATE FUNCTION app_mfa_retry_after(p_user uuid)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT coalesce((
    SELECT greatest(0, ceil(extract(epoch FROM
      code_failures_since
      + CASE WHEN lockouts >= 3 AND lockouts_since > now() - interval '24 hours'
             THEN interval '1 hour' ELSE interval '15 minutes' END
      - now())))::int
    FROM user_mfa WHERE user_id = p_user AND code_failures >= 5 AND code_failures_since IS NOT NULL
  ), 0)
$$;
--> statement-breakpoint
-- A password reset proved the mailbox: whoever was guessing codes with the old
-- password no longer has it. Clear the limit and any sign-in in progress.
CREATE FUNCTION app_mfa_password_reset(p_user uuid)
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  UPDATE user_mfa SET code_failures = 0, code_failures_since = NULL, lockouts = 0, lockouts_since = NULL
  WHERE user_id = p_user;
  DELETE FROM mfa_challenges WHERE user_id = p_user;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_mfa_disable(p_user uuid, p_code text, p_ip text)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  r text;
BEGIN
  r := mfa_code_check(p_user, p_code, true, p_ip);
  IF r NOT IN ('ok', 'recovery') THEN
    RETURN r;
  END IF;
  DELETE FROM user_mfa WHERE user_id = p_user;
  DELETE FROM user_recovery_codes WHERE user_id = p_user;
  DELETE FROM mfa_challenges WHERE user_id = p_user;
  UPDATE users SET mfa_enabled_at = NULL, updated_at = now() WHERE id = p_user;
  PERFORM mfa_audit(p_user, p_ip, 'auth.mfa_disabled', '{}'::jsonb);
  RETURN 'ok';
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_admin_reset_user_mfa(p_token text, p_user uuid, p_reason text)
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
  -- As for locking: an administrator's account is not changed from the portal.
  IF p_user = s.user_id OR EXISTS (
      SELECT 1 FROM platform_admins p WHERE p.user_id = p_user AND p.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'admin:CANNOT_RESET_ADMIN';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM user_mfa WHERE user_id = p_user AND confirmed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'admin:MFA_NOT_ENABLED';
  END IF;
  DELETE FROM user_mfa WHERE user_id = p_user;
  DELETE FROM user_recovery_codes WHERE user_id = p_user;
  DELETE FROM mfa_challenges WHERE user_id = p_user;
  UPDATE users SET mfa_enabled_at = NULL, updated_at = now() WHERE id = p_user;
  PERFORM admin_audit(s, NULL, 'admin.user_mfa_reset', 'user', p_user::text,
    jsonb_build_object('reason', left(p_reason, 500)));
END
$$;
--> statement-breakpoint
DO $$
DECLARE
  f text;
BEGIN
  REVOKE ALL ON FUNCTION mfa_code_check(uuid, text, boolean, text) FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    REVOKE ALL ON FUNCTION mfa_code_check(uuid, text, boolean, text) FROM mailora_app;
  END IF;
  FOREACH f IN ARRAY ARRAY['app_mfa_retry_after(uuid)', 'app_mfa_password_reset(uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO mailora_app', f);
    END IF;
  END LOOP;
END
$$;
