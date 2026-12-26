import type pg from 'pg';

/**
 * The API and worker rely on their database role being subject to RLS and
 * unable to read password hashes directly (AUD-022). Returns a description of
 * the problem, or null if the role is safe. Production startup refuses on any
 * problem; development only warns.
 */
export async function checkRestrictedRole(pool: pg.Pool): Promise<string | null> {
  const { rows } = await pool.query<{
    rolsuper: boolean;
    rolbypassrls: boolean;
    rolname: string;
    reads_password_hash: boolean | null;
    admin_drift: boolean | null;
  }>(
    `SELECT rolname, rolsuper, rolbypassrls,
            CASE WHEN to_regclass('public.users') IS NULL THEN NULL
                 ELSE has_column_privilege(current_user, 'public.users', 'password_hash', 'SELECT')
            END AS reads_password_hash,
            CASE WHEN to_regclass('public.platform_admins') IS NULL THEN NULL
                 ELSE has_column_privilege(current_user, 'public.users', 'locked_at', 'UPDATE')
                   OR has_table_privilege(current_user, 'public.platform_admins', 'SELECT, INSERT, UPDATE, DELETE')
                   OR has_table_privilege(current_user, 'public.admin_sessions', 'SELECT, INSERT, UPDATE, DELETE')
                   OR has_column_privilege(current_user, 'public.organisations', 'status', 'UPDATE')
                   OR EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                              WHERE n.nspname = 'public'
                                AND p.proname IN ('admin_session_check', 'admin_audit', 'admin_audit_user', 'admin_hotp')
                                AND has_function_privilege(current_user, p.oid, 'EXECUTE'))
            END AS admin_drift
       FROM pg_roles WHERE rolname = current_user`,
  );
  const role = rows[0];
  if (!role) return 'Could not determine the database role';
  if (role.rolsuper || role.rolbypassrls) {
    return `Database role "${role.rolname}" bypasses row-level security; DATABASE_URL must use the restricted application role`;
  }
  if (role.reads_password_hash) {
    return `Database role "${role.rolname}" can read users.password_hash; revoke table-level SELECT on users and grant only the non-secret columns (see scripts/setup-local-db.sh)`;
  }
  if (role.admin_drift) {
    // ADR-0017: the app must not reach admin tables or lock and unlock users itself.
    return `Database role "${role.rolname}" can reach platform_admins or admin_sessions, set users.locked_at or organisations.status, or run the internal admin functions; reapply the grants in migration 0027 (see scripts/setup-local-db.sh)`;
  }
  return null;
}
