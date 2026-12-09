#!/bin/sh
# Step: per-service least-privilege Postgres roles.
#
#   bridge_app  → owns chat_db only       (dialogue_bridge)
#   agents_app  → owns agent_runtime only (agents)
# Neither is a superuser, creates databases or roles, or reaches the other's
# database; `admin` is held only by chat_postgres and this job. Runs as `admin`
# over the libpq env (PGHOST, PGUSER, PGSSLMODE, …). Passwords reach psql through
# this process's environment only — never a command line, where `ps` shows them.
# The SQL: /opt/setup/sql/db_roles.sql (+ own_objects.sql).
set -eu
. /opt/setup/lib.sh

PGPASSWORD=$(read_secret POSTGRES_PASSWORD)
BRIDGE_DB_PASSWORD=$(read_secret BRIDGE_DB_PASSWORD)
AGENTS_DB_PASSWORD=$(read_secret AGENTS_DB_PASSWORD)

# A service password equal to the admin one (or to each other) would undo the split.
if [ "$BRIDGE_DB_PASSWORD" = "$PGPASSWORD" ] || [ "$AGENTS_DB_PASSWORD" = "$PGPASSWORD" ] \
    || [ "$BRIDGE_DB_PASSWORD" = "$AGENTS_DB_PASSWORD" ]; then
    echo "setup: the bridge, agents and admin passwords must all differ" >&2
    exit 1
fi
export PGPASSWORD BRIDGE_DB_PASSWORD AGENTS_DB_PASSWORD

wait_for_postgres
psql -X -q -v ON_ERROR_STOP=1 -d postgres -f /opt/setup/sql/db_roles.sql
echo "setup: roles applied (bridge_app → chat_db, agents_app → agent_runtime)"
