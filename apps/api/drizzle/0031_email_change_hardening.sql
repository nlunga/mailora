-- Slice 22a, after the independent review (AUD-389, AUD-391, AUD-393):
-- * a requested address expires with its link (users.pending_email_expires_at);
-- * an email_change link names the address it confirms (user_tokens.address),
--   which must still be the pending one when it is opened;
-- * locking a user also cancels a pending email change and its link, as a
--   password reset or change now does in the application.
ALTER TABLE "user_tokens" ADD COLUMN "address" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "pending_email_expires_at" timestamp with time zone;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    GRANT SELECT (pending_email_expires_at), UPDATE (pending_email_expires_at) ON users TO mailora_app;
  END IF;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_admin_set_user_lock(p_token text, p_user uuid, p_locked boolean, p_reason text)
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
  UPDATE users SET locked_at = CASE WHEN p_locked THEN coalesce(locked_at, now()) END,
    pending_email = CASE WHEN p_locked THEN NULL ELSE pending_email END,
    pending_email_expires_at = CASE WHEN p_locked THEN NULL ELSE pending_email_expires_at END,
    updated_at = now()
  WHERE id = p_user;
  IF p_locked THEN
    DELETE FROM sessions WHERE user_id = p_user;
    -- A link already sent must not move a locked account to another address.
    DELETE FROM user_tokens
    WHERE user_id = p_user AND purpose = 'email_change' AND used_at IS NULL;
  END IF;
  PERFORM admin_audit(s, NULL, CASE WHEN p_locked THEN 'admin.user_locked' ELSE 'admin.user_unlocked' END,
    'user', p_user::text, jsonb_build_object('reason', left(p_reason, 500)));
END
$$;
