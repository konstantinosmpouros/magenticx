-- Per-service least-privilege roles (setup step 10_db_roles.sh, as the `admin` superuser).
--
-- End state, re-applied on every run:
--   bridge_app  owns chat_db       and everything in it; cannot reach agent_runtime
--   agents_app  owns agent_runtime and everything in it; cannot reach chat_db
--   neither is a superuser, creates databases/roles, replicates or bypasses RLS
--   PUBLIC loses CONNECT/TEMP on every database, so a new role reaches nothing
--   until it is granted.
-- The passwords come from the environment (\getenv), never from this file.

\getenv bridge_pw BRIDGE_DB_PASSWORD
\getenv agents_pw AGENTS_DB_PASSWORD

-- --- roles -------------------------------------------------------------------
SELECT format('CREATE ROLE %I LOGIN', r)
FROM unnest(ARRAY['bridge_app', 'agents_app']) AS r
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r)
\gexec

ALTER ROLE bridge_app WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT;
ALTER ROLE agents_app WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT;

-- Re-synced every run: a rotation is a new Swarm secret + a redeploy.
SELECT format('ALTER ROLE bridge_app PASSWORD %L', :'bridge_pw') \gexec
SELECT format('ALTER ROLE agents_app PASSWORD %L', :'agents_pw') \gexec

-- --- databases ---------------------------------------------------------------
-- chat_db exists from first init (POSTGRES_DB); agent_runtime is made here,
-- because agents_app may not create databases.
SELECT 'CREATE DATABASE agent_runtime'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'agent_runtime')
\gexec

ALTER DATABASE chat_db OWNER TO bridge_app;
ALTER DATABASE agent_runtime OWNER TO agents_app;

REVOKE ALL ON DATABASE chat_db, agent_runtime, postgres, template1 FROM PUBLIC;

-- --- objects inside each database -------------------------------------------
-- Tables created before this job (by `admin`) move to their service's role.
\connect chat_db
-- pgvector needs a superuser to install; the bridge's migration 0010 then
-- finds it present (CREATE EXTENSION IF NOT EXISTS).
CREATE EXTENSION IF NOT EXISTS vector;
SELECT set_config('setup.owner', 'bridge_app', false) \gset
\ir own_objects.sql

\connect agent_runtime
SELECT set_config('setup.owner', 'agents_app', false) \gset
\ir own_objects.sql
