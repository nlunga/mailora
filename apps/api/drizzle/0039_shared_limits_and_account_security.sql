ALTER TYPE "public"."user_token_purpose" ADD VALUE 'email_change_undo';--> statement-breakpoint
ALTER TABLE "organisations" ADD COLUMN "require_mfa" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- ---- AUD-037: finished invitations are kept 30 days, then deleted -----------
-- Accepted, revoked or expired invitations only name an address and a role;
-- the team page shows them for a month, then the hourly cleanup removes them.
CREATE FUNCTION app_purge_finished_invitations(p_batch integer)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  deleted integer;
BEGIN
  DELETE FROM invitations
  WHERE id IN (
    SELECT id FROM invitations
    WHERE greatest(
            coalesce(accepted_at, '-infinity'),
            coalesce(revoked_at, '-infinity'),
            CASE WHEN accepted_at IS NULL AND revoked_at IS NULL THEN expires_at ELSE '-infinity' END
          ) < now() - interval '30 days'
    LIMIT least(greatest(p_batch, 1), 10000)
  );
  GET DIAGNOSTICS deleted = ROW_COUNT;
  RETURN deleted;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_purge_finished_invitations(integer) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    GRANT EXECUTE ON FUNCTION app_purge_finished_invitations(integer) TO mailora_app;
  END IF;
END
$$;
--> statement-breakpoint
-- ---- AUD-228, AUD-235, AUD-203: rate-limit windows shared by every process --
-- Fixed windows counted in the database, so limits hold across API and worker
-- processes. Keys are SHA-256 hashes (no addresses stored). Unlogged: a crash
-- only forgets current windows. Reached only through the functions below.
CREATE UNLOGGED TABLE rate_limit_windows (
  scope text NOT NULL,
  key_hash bytea NOT NULL,
  window_start timestamptz NOT NULL,
  count integer NOT NULL,
  PRIMARY KEY (scope, key_hash, window_start)
);
--> statement-breakpoint
CREATE INDEX rate_limit_windows_start_idx ON rate_limit_windows (window_start);
--> statement-breakpoint
-- No policies: nothing but the functions below (owner rights) reads or writes it.
ALTER TABLE rate_limit_windows ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE rate_limit_windows FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Counts one hit unless the window is full. Returns whether it was counted,
-- how many remain and the milliseconds until the window resets.
CREATE FUNCTION app_rate_take(p_scope text, p_key_hash bytea, p_max integer, p_window_seconds integer)
RETURNS TABLE (allowed boolean, remaining integer, reset_ms integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  w integer := greatest(p_window_seconds, 1);
  t timestamptz := clock_timestamp();
  start timestamptz := to_timestamp(floor(extract(epoch FROM t) / w) * w);
  n integer;
BEGIN
  IF char_length(p_scope) > 40 OR octet_length(p_key_hash) > 64 THEN
    RAISE EXCEPTION 'rate limit key too long';
  END IF;
  INSERT INTO rate_limit_windows AS r (scope, key_hash, window_start, count)
  VALUES (p_scope, p_key_hash, start, 1)
  ON CONFLICT (scope, key_hash, window_start)
  DO UPDATE SET count = r.count + 1 WHERE r.count < p_max
  RETURNING r.count INTO n;
  allowed := n IS NOT NULL AND n <= p_max;
  remaining := CASE WHEN allowed THEN greatest(p_max - n, 0) ELSE 0 END;
  reset_ms := greatest(0, ceil(extract(epoch FROM (start + make_interval(secs => w) - t)) * 1000))::integer;
  RETURN NEXT;
END
$$;
--> statement-breakpoint
-- Whether the key's current window is already full, without counting a hit.
CREATE FUNCTION app_rate_is_over(p_scope text, p_key_hash bytea, p_max integer, p_window_seconds integer)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT coalesce((
    SELECT count >= p_max FROM rate_limit_windows
    WHERE scope = p_scope AND key_hash = p_key_hash
      AND window_start = to_timestamp(
        floor(extract(epoch FROM clock_timestamp()) / greatest(p_window_seconds, 1))
        * greatest(p_window_seconds, 1))
  ), false);
$$;
--> statement-breakpoint
-- Windows are at most an hour long: older ones are deleted hourly.
CREATE FUNCTION app_purge_rate_limit_windows()
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  deleted integer;
BEGIN
  DELETE FROM rate_limit_windows WHERE window_start < clock_timestamp() - interval '2 hours';
  GET DIAGNOSTICS deleted = ROW_COUNT;
  RETURN deleted;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_rate_take(text, bytea, integer, integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_rate_is_over(text, bytea, integer, integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_purge_rate_limit_windows() FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    REVOKE ALL ON rate_limit_windows FROM mailora_app;
    GRANT EXECUTE ON FUNCTION app_rate_take(text, bytea, integer, integer) TO mailora_app;
    GRANT EXECUTE ON FUNCTION app_rate_is_over(text, bytea, integer, integer) TO mailora_app;
    GRANT EXECUTE ON FUNCTION app_purge_rate_limit_windows() TO mailora_app;
  END IF;
END
$$;
--> statement-breakpoint
-- ---- AUD-400: the admin users list shows who has two-factor sign-in on ------
DROP FUNCTION app_admin_users(text, text, timestamptz, uuid, integer);
--> statement-breakpoint
CREATE FUNCTION app_admin_users(p_token text, p_search text, p_after_created timestamptz, p_after_id uuid, p_limit integer)
RETURNS TABLE (id uuid, name text, email text, email_verified boolean, locked boolean, created_at timestamptz,
               organisations bigint, last_seen_at timestamptz, is_admin boolean, mfa_enabled boolean)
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
         EXISTS (SELECT 1 FROM platform_admins p WHERE p.user_id = u.id AND p.revoked_at IS NULL),
         u.mfa_enabled_at IS NOT NULL
  FROM users u
  WHERE (p_search IS NULL OR u.email ILIKE pat ESCAPE '\' OR u.name ILIKE pat ESCAPE '\')
    AND (p_after_created IS NULL OR (u.created_at, u.id) < (p_after_created, p_after_id))
  ORDER BY u.created_at DESC, u.id DESC
  LIMIT least(greatest(p_limit, 1), 100);
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_admin_users(text, text, timestamptz, uuid, integer) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    GRANT EXECUTE ON FUNCTION app_admin_users(text, text, timestamptz, uuid, integer) TO mailora_app;
  END IF;
END
$$;
--> statement-breakpoint
-- AUD-400: owners and admins set the requirement through the API.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    GRANT UPDATE (require_mfa) ON organisations TO mailora_app;
  END IF;
END
$$;
