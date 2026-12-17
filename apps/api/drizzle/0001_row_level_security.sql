-- Row-level security: database-enforced tenant isolation (ADR-0003).
--
-- The application connects as a non-owner role without BYPASSRLS. Every
-- transaction that touches tenant data first calls set_config('app.org_id', ...)
-- and set_config('app.user_id', ...) with is_local = true (see src/db/tenant.ts).
-- With no context set, these policies hide every tenant row.
--
-- FORCE ROW LEVEL SECURITY makes the policies apply to the table owner as well,
-- unless that role has BYPASSRLS. The dedicated owner role does (backups need
-- it) and is never given to the application runtime; the API refuses to start
-- in production if its own role can bypass RLS (src/db/role-check.ts).
-- Referential-integrity checks are unaffected by RLS.

CREATE FUNCTION app_current_org_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(current_setting('app.org_id', true), '')::uuid $$;
--> statement-breakpoint
CREATE FUNCTION app_current_user_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;
--> statement-breakpoint

-- Emails are compared exactly; the application lower-cases them. Enforce it.
ALTER TABLE users ADD CONSTRAINT users_email_lowercase_check CHECK (email = lower(email));
--> statement-breakpoint

-- memberships: visible within the active organisation, plus the acting user's
-- own memberships (needed to list and switch organisations). Writes only within
-- the active organisation.
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY memberships_select ON memberships FOR SELECT
  USING (organisation_id = app_current_org_id() OR user_id = app_current_user_id());
--> statement-breakpoint
CREATE POLICY memberships_insert ON memberships FOR INSERT
  WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY memberships_update ON memberships FOR UPDATE
  USING (organisation_id = app_current_org_id())
  WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY memberships_delete ON memberships FOR DELETE
  USING (organisation_id = app_current_org_id());
--> statement-breakpoint

-- organisations: the active organisation, plus organisations the acting user
-- belongs to. No DELETE policy: organisation deletion is a privileged,
-- audited operation that will be implemented deliberately.
ALTER TABLE organisations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE organisations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY organisations_select ON organisations FOR SELECT
  USING (
    id = app_current_org_id()
    OR id IN (SELECT m.organisation_id FROM memberships m WHERE m.user_id = app_current_user_id())
  );
--> statement-breakpoint
CREATE POLICY organisations_insert ON organisations FOR INSERT
  WITH CHECK (id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY organisations_update ON organisations FOR UPDATE
  USING (id = app_current_org_id())
  WITH CHECK (id = app_current_org_id());
--> statement-breakpoint

-- audit_logs: organisation rows readable only inside that organisation. Rows
-- with no organisation (e.g. login events) are write-only for the app role.
-- No UPDATE or DELETE policy: the log is append-only for the application.
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY audit_logs_select ON audit_logs FOR SELECT
  USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY audit_logs_insert ON audit_logs FOR INSERT
  WITH CHECK (organisation_id IS NULL OR organisation_id = app_current_org_id());
