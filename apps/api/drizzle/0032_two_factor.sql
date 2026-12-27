-- Slice 22b (AUD-362, ADR-0020): two-factor sign-in for ordinary accounts.
-- The TOTP secret and the recovery-code hashes are readable only by the
-- functions below (run as the owner); the app role has no privileges on those
-- tables, so it cannot read a secret back once set up, and every code is
-- checked here: one step of drift either way, a time step accepted once, five
-- wrong codes in 15 minutes refuse even a right one (the row is locked while a
-- code is checked, so parallel guesses count too). Recovery codes are
-- single-use, stored as SHA-256 of the code without spaces or dashes,
-- upper-cased (the application hashes the same way).
CREATE TABLE "mfa_challenges" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_mfa" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"totp_secret" "bytea" NOT NULL,
	"confirmed_at" timestamp with time zone,
	"last_totp_step" bigint,
	"code_failures" integer DEFAULT 0 NOT NULL,
	"code_failures_since" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_recovery_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"code_hash" text NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "mfa_enabled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mfa_challenges" ADD CONSTRAINT "mfa_challenges_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_mfa" ADD CONSTRAINT "user_mfa_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_recovery_codes" ADD CONSTRAINT "user_recovery_codes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mfa_challenges_expires_idx" ON "mfa_challenges" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "user_recovery_codes_user_hash_key" ON "user_recovery_codes" USING btree ("user_id","code_hash");--> statement-breakpoint
ALTER TABLE user_mfa ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE user_recovery_codes ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    REVOKE ALL ON user_mfa, user_recovery_codes FROM mailora_app;
    -- Kept by the functions below; the app reads it (sign-in, the team list).
    GRANT SELECT (mfa_enabled_at) ON users TO mailora_app;
  END IF;
END
$$;
--> statement-breakpoint
-- A user's own audit row (not a platform action). Internal.
CREATE FUNCTION mfa_audit(p_user uuid, p_ip text, p_action text, p_metadata jsonb)
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  INSERT INTO audit_logs (organisation_id, actor_user_id, action, metadata, ip_address, is_platform_action)
  VALUES (NULL, p_user, p_action, coalesce(p_metadata, '{}'::jsonb), nullif(p_ip, '')::inet, false)
$$;
--> statement-breakpoint
-- Check a code for a user. p_confirmed: true for an active setup (TOTP or a
-- recovery code), false for a setup in progress (TOTP only). Internal.
-- Outcomes: ok, recovery (a recovery code was used), invalid, used (a time
-- step already accepted), throttled, none (no such setup).
CREATE FUNCTION mfa_code_check(p_user uuid, p_code text, p_confirmed boolean, p_ip text)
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
  code text := upper(regexp_replace(coalesce(p_code, ''), '[[:space:]-]', '', 'g'));
  used_id uuid;
BEGIN
  SELECT * INTO m FROM user_mfa
  WHERE user_id = p_user AND (confirmed_at IS NOT NULL) = p_confirmed
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'none';
  END IF;
  fresh := m.code_failures_since IS NULL OR m.code_failures_since <= now() - interval '15 minutes';
  IF NOT fresh AND m.code_failures >= 5 THEN
    RETURN 'throttled';
  END IF;
  IF code ~ '^[0-9]{6}$' THEN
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
  END IF;
  UPDATE user_mfa
  SET code_failures = CASE WHEN fresh THEN 1 ELSE code_failures + 1 END,
      code_failures_since = CASE WHEN fresh THEN now() ELSE code_failures_since END
  WHERE user_id = p_user;
  PERFORM mfa_audit(p_user, p_ip, 'auth.mfa_failed',
    CASE WHEN matched IS NULL THEN '{}'::jsonb ELSE '{"replayed": true}'::jsonb END);
  RETURN CASE WHEN matched IS NULL THEN 'invalid' ELSE 'used' END;
END
$$;
--> statement-breakpoint
-- Start (or restart) a setup with a secret the application made and showed
-- once. Refused while two-factor sign-in is on: turn it off first.
CREATE FUNCTION app_mfa_begin(p_user uuid, p_secret bytea)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF length(p_secret) < 16 THEN
    RAISE EXCEPTION 'mfa:WEAK_SECRET';
  END IF;
  IF EXISTS (SELECT 1 FROM user_mfa WHERE user_id = p_user AND confirmed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'mfa:ALREADY_ENABLED';
  END IF;
  INSERT INTO user_mfa (user_id, totp_secret) VALUES (p_user, p_secret)
  ON CONFLICT (user_id) DO UPDATE
    SET totp_secret = excluded.totp_secret, last_totp_step = NULL, code_failures = 0,
        code_failures_since = NULL, created_at = now()
    WHERE user_mfa.confirmed_at IS NULL;
END
$$;
--> statement-breakpoint
-- Finish a setup with a code from the app; store the new recovery codes.
CREATE FUNCTION app_mfa_enable(p_user uuid, p_code text, p_ip text, p_recovery_hashes text[])
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  r text;
BEGIN
  IF coalesce(array_length(p_recovery_hashes, 1), 0) <> 10 THEN
    RAISE EXCEPTION 'mfa:RECOVERY_CODES';
  END IF;
  r := mfa_code_check(p_user, p_code, false, p_ip);
  IF r <> 'ok' THEN
    RETURN r;
  END IF;
  UPDATE user_mfa SET confirmed_at = now() WHERE user_id = p_user;
  UPDATE users SET mfa_enabled_at = now(), updated_at = now() WHERE id = p_user;
  DELETE FROM user_recovery_codes WHERE user_id = p_user;
  INSERT INTO user_recovery_codes (user_id, code_hash) SELECT p_user, h FROM unnest(p_recovery_hashes) h;
  PERFORM mfa_audit(p_user, p_ip, 'auth.mfa_enabled', '{}'::jsonb);
  RETURN 'ok';
END
$$;
--> statement-breakpoint
-- A code at sign-in (or to confirm a sensitive change).
CREATE FUNCTION app_mfa_check(p_user uuid, p_code text, p_ip text)
RETURNS text
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT mfa_code_check(p_user, p_code, true, p_ip)
$$;
--> statement-breakpoint
-- Turn it off, with a code (or a recovery code).
CREATE FUNCTION app_mfa_disable(p_user uuid, p_code text, p_ip text)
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
  UPDATE users SET mfa_enabled_at = NULL, updated_at = now() WHERE id = p_user;
  PERFORM mfa_audit(p_user, p_ip, 'auth.mfa_disabled', '{}'::jsonb);
  RETURN 'ok';
END
$$;
--> statement-breakpoint
-- Replace the recovery codes, with a code (or a recovery code).
CREATE FUNCTION app_mfa_regenerate_recovery(p_user uuid, p_code text, p_ip text, p_recovery_hashes text[])
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  r text;
BEGIN
  IF coalesce(array_length(p_recovery_hashes, 1), 0) <> 10 THEN
    RAISE EXCEPTION 'mfa:RECOVERY_CODES';
  END IF;
  r := mfa_code_check(p_user, p_code, true, p_ip);
  IF r NOT IN ('ok', 'recovery') THEN
    RETURN r;
  END IF;
  DELETE FROM user_recovery_codes WHERE user_id = p_user;
  INSERT INTO user_recovery_codes (user_id, code_hash) SELECT p_user, h FROM unnest(p_recovery_hashes) h;
  PERFORM mfa_audit(p_user, p_ip, 'auth.mfa_recovery_regenerated', '{}'::jsonb);
  RETURN 'ok';
END
$$;
--> statement-breakpoint
-- How many unused recovery codes a user has left.
CREATE FUNCTION app_mfa_recovery_left(p_user uuid)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT count(*)::int FROM user_recovery_codes WHERE user_id = p_user AND used_at IS NULL
$$;
--> statement-breakpoint
-- A platform administrator turns it off for someone who lost both their
-- phone and their recovery codes. Audited as a platform action with a reason.
CREATE FUNCTION app_admin_reset_user_mfa(p_token text, p_user uuid, p_reason text)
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
  DELETE FROM user_mfa WHERE user_id = p_user;
  DELETE FROM user_recovery_codes WHERE user_id = p_user;
  DELETE FROM mfa_challenges WHERE user_id = p_user;
  UPDATE users SET mfa_enabled_at = NULL, updated_at = now() WHERE id = p_user;
  PERFORM admin_audit(s, NULL, 'admin.user_mfa_reset', 'user', p_user::text,
    jsonb_build_object('reason', left(p_reason, 500)));
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION mfa_audit(uuid, text, text, jsonb) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION mfa_code_check(uuid, text, boolean, text) FROM PUBLIC;--> statement-breakpoint
DO $$
DECLARE
  f text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    REVOKE ALL ON FUNCTION mfa_audit(uuid, text, text, jsonb) FROM mailora_app;
    REVOKE ALL ON FUNCTION mfa_code_check(uuid, text, boolean, text) FROM mailora_app;
  END IF;
  FOREACH f IN ARRAY ARRAY[
    'app_mfa_begin(uuid, bytea)',
    'app_mfa_enable(uuid, text, text, text[])',
    'app_mfa_check(uuid, text, text)',
    'app_mfa_disable(uuid, text, text)',
    'app_mfa_regenerate_recovery(uuid, text, text, text[])',
    'app_mfa_recovery_left(uuid)',
    'app_admin_reset_user_mfa(text, uuid, text)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO mailora_app', f);
    END IF;
  END LOOP;
END
$$;
