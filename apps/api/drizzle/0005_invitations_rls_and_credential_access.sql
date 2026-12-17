-- Invitations RLS, credential isolation (AUD-022) and token-based lookups.

ALTER TABLE invitations ADD CONSTRAINT invitations_email_lowercase_check CHECK (email = lower(email));
--> statement-breakpoint

-- invitations: organisation-scoped like every tenant table (ADR-0003).
ALTER TABLE invitations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE invitations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY invitations_select ON invitations FOR SELECT
  USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY invitations_insert ON invitations FOR INSERT
  WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY invitations_update ON invitations FOR UPDATE
  USING (organisation_id = app_current_org_id())
  WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY invitations_delete ON invitations FOR DELETE
  USING (organisation_id = app_current_org_id());
--> statement-breakpoint

-- The invitee holds only the emailed token, not an organisation context. This
-- returns the single invitation whose token hash matches exactly, plus the
-- display names the acceptance page needs. SECURITY DEFINER (runs as the owner,
-- which bypasses RLS), so it is kept minimal: exact-match lookup, no writes.
CREATE FUNCTION app_invitation_by_token_hash(p_token_hash text)
RETURNS TABLE (
  id uuid,
  organisation_id uuid,
  organisation_name text,
  organisation_status organisation_status,
  email text,
  role organisation_role,
  inviter_name text,
  expires_at timestamptz,
  accepted_at timestamptz,
  revoked_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT i.id, i.organisation_id, o.name, o.status, i.email, i.role, u.name,
         i.expires_at, i.accepted_at, i.revoked_at
  FROM invitations i
  JOIN organisations o ON o.id = i.organisation_id
  LEFT JOIN users u ON u.id = i.invited_by_user_id
  WHERE i.token_hash = p_token_hash
    AND p_token_hash IS NOT NULL
  LIMIT 1
$$;
--> statement-breakpoint

-- AUD-022: the application role may no longer read password hashes directly.
-- Login obtains one hash by exact email through this function, so an ordinary
-- query mistake (a missing filter, selecting all columns) cannot expose hashes.
-- Limit: the app role can still list emails, so SQL injection running as that
-- role could call this per email. It is a guard against accidents, not a
-- substitute for parameterised queries.
CREATE FUNCTION app_credentials_for_email(p_email text)
RETURNS TABLE (user_id uuid, password_hash text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT u.id, u.password_hash FROM users u WHERE u.email = p_email LIMIT 1
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app_invitation_by_token_hash(text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_credentials_for_email(text) FROM PUBLIC;
--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    GRANT EXECUTE ON FUNCTION app_invitation_by_token_hash(text) TO mailora_app;
    GRANT EXECUTE ON FUNCTION app_credentials_for_email(text) TO mailora_app;
    REVOKE SELECT ON users FROM mailora_app;
    GRANT SELECT (id, email, name, email_verified_at, created_at, updated_at) ON users TO mailora_app;
  END IF;
END
$$;
