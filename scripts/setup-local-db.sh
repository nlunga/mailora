#!/usr/bin/env bash
# Creates the local development and test databases and their roles.
# Idempotent: safe to re-run, before or after migrations; it never widens
# the application role's privileges on existing tables. Never drops anything.
#
# Roles (ADR-0003):
#   mailora_owner - owns the schema; runs migrations, backups and maintenance.
#                   BYPASSRLS (pg_dump needs it). Never given to the app runtime.
#   mailora_app   - used by the running application; DML only, subject to RLS
#
# Local-only passwords below are development defaults. NEVER reuse them in
# production; see docs/DEPLOYMENT_STRATEGY.md.
#
# Connects as the current OS user by default (Homebrew/Postgres.app). Override
# with standard libpq variables, e.g. PGHOST=localhost PGUSER=postgres.
set -euo pipefail

OWNER_PASSWORD="${MAILORA_OWNER_PASSWORD:-mailora_owner}"
APP_PASSWORD="${MAILORA_APP_PASSWORD:-mailora_app}"
if [[ $# -gt 0 ]]; then DATABASES=("$@"); else DATABASES=(mailora_dev mailora_test); fi

psql_admin() { psql -v ON_ERROR_STOP=1 -X -q -d "${PGDATABASE:-postgres}" "$@"; }

psql_admin \
  -v owner_pw="$OWNER_PASSWORD" -v app_pw="$APP_PASSWORD" <<'SQL'
SELECT 'CREATE ROLE mailora_owner LOGIN' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_owner')\gexec
SELECT 'CREATE ROLE mailora_app LOGIN NOBYPASSRLS' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app')\gexec
ALTER ROLE mailora_owner WITH LOGIN BYPASSRLS PASSWORD :'owner_pw';
ALTER ROLE mailora_app WITH LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD :'app_pw';
SQL

for db in "${DATABASES[@]}"; do
  exists=$(psql_admin -tAc "SELECT 1 FROM pg_database WHERE datname = '$db'")
  if [[ "$exists" != "1" ]]; then
    psql_admin -c "CREATE DATABASE \"$db\" OWNER mailora_owner"
    echo "Created database $db"
  fi
  psql -v ON_ERROR_STOP=1 -X -q -d "$db" <<'SQL'
REVOKE ALL ON SCHEMA public FROM PUBLIC;
ALTER SCHEMA public OWNER TO mailora_owner;
GRANT USAGE ON SCHEMA public TO mailora_app;
ALTER DEFAULT PRIVILEGES FOR ROLE mailora_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO mailora_app;
ALTER DEFAULT PRIVILEGES FOR ROLE mailora_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO mailora_app;
ALTER DEFAULT PRIVILEGES FOR ROLE mailora_owner IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO mailora_app;
-- No blanket GRANT ON ALL TABLES (AUD-272): migrations run as mailora_owner,
-- so the default privileges above cover every table they create, and the
-- migrations then narrow those grants (read-only, append-only, column lists,
-- function-only tables). Re-granting here undid that on every re-run.
SQL
  echo "Configured database $db"
done
