-- AUD-387 review: an undo also removes two-factor sign-in that whoever changed
-- the address may have set up. Callable only in the transaction that has just
-- used an undo link for this user (its used_at is this transaction's now()),
-- so the application cannot use it to turn two-factor off at will. Clears only
-- two-factor turned on at most 24 hours (the life of a pending change) before
-- the change being undone, or after it; older two-factor is the owner's.
CREATE FUNCTION app_mfa_clear_for_undo(p_user uuid)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  changed_at timestamptz;
  enabled_at timestamptz;
BEGIN
  SELECT created_at INTO changed_at
  FROM user_tokens
  WHERE user_id = p_user AND purpose = 'email_change_undo' AND used_at = now()
  ORDER BY created_at
  LIMIT 1;
  IF changed_at IS NULL THEN
    RAISE EXCEPTION 'no undo link was used for this user in this transaction';
  END IF;
  SELECT mfa_enabled_at INTO enabled_at FROM users WHERE id = p_user FOR UPDATE;
  IF enabled_at IS NULL OR enabled_at < changed_at - interval '24 hours' THEN
    RETURN false;
  END IF;
  DELETE FROM user_mfa WHERE user_id = p_user;
  DELETE FROM user_recovery_codes WHERE user_id = p_user;
  DELETE FROM mfa_challenges WHERE user_id = p_user;
  UPDATE users SET mfa_enabled_at = NULL, updated_at = now() WHERE id = p_user;
  RETURN true;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_mfa_clear_for_undo(uuid) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    GRANT EXECUTE ON FUNCTION app_mfa_clear_for_undo(uuid) TO mailora_app;
  END IF;
END
$$;
