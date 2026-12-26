#!/bin/sh
# First start of an empty data volume only (the postgres image runs
# /docker-entrypoint-initdb.d once). Creates the two roles and the database
# (ADR-0003): mailora_owner owns the schema and runs migrations and backups;
# mailora_app is what the API and worker use, bound by row-level security.
# The role names are fixed: migrations grant to mailora_app by name.
set -eu
: "${MAILORA_OWNER_PASSWORD:?Set MAILORA_OWNER_PASSWORD}"
: "${MAILORA_APP_PASSWORD:?Set MAILORA_APP_PASSWORD}"
: "${MAILORA_DB:=mailora}"

psql -v ON_ERROR_STOP=1 -X -q --username "$POSTGRES_USER" --dbname postgres \
  -v owner_pw="$MAILORA_OWNER_PASSWORD" -v app_pw="$MAILORA_APP_PASSWORD" -v db="$MAILORA_DB" <<'SQL'
CREATE ROLE mailora_owner LOGIN BYPASSRLS PASSWORD :'owner_pw';
CREATE ROLE mailora_app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD :'app_pw';
CREATE DATABASE :"db" OWNER mailora_owner;
SQL

psql -v ON_ERROR_STOP=1 -X -q --username "$POSTGRES_USER" --dbname "$MAILORA_DB" <<'SQL'
REVOKE ALL ON SCHEMA public FROM PUBLIC;
ALTER SCHEMA public OWNER TO mailora_owner;
GRANT USAGE ON SCHEMA public TO mailora_app;
ALTER DEFAULT PRIVILEGES FOR ROLE mailora_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO mailora_app;
ALTER DEFAULT PRIVILEGES FOR ROLE mailora_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO mailora_app;
ALTER DEFAULT PRIVILEGES FOR ROLE mailora_owner IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO mailora_app;
SQL
echo "mailora: roles and database created"
