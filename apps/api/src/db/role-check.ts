import type pg from 'pg';

/**
 * Tenant isolation relies on the API's database role being subject to RLS.
 * Returns a description of the problem, or null if the role is safe.
 */
export async function checkRestrictedRole(pool: pg.Pool): Promise<string | null> {
  const { rows } = await pool.query<{ rolsuper: boolean; rolbypassrls: boolean; rolname: string }>(
    'SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user',
  );
  const role = rows[0];
  if (!role) return 'Could not determine the database role';
  if (role.rolsuper || role.rolbypassrls) {
    return `Database role "${role.rolname}" bypasses row-level security; DATABASE_URL must use the restricted application role`;
  }
  return null;
}
