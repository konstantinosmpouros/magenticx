#!/bin/sh
# Step: rebuild text indexes when the OS collation changed under Postgres.
#
# Postgres sorts text with the OS's glibc. When the image's glibc moves (e.g.
# 2.36 → 2.41 when pgvector/pgvector:pg16 was rebuilt on a newer Debian), the
# order of existing text indexes may no longer match how new values compare:
# lookups can miss rows and UNIQUE checks can let duplicates in. Postgres warns
# ("collation version mismatch") but does not fix it.
#
# For every database that accepts connections whose recorded collation version
# differs from the OS one: REINDEX DATABASE CONCURRENTLY (no table locks; the
# services keep running), then REFRESH COLLATION VERSION so the warning stops.
# A database already in step is left alone, so the step is a no-op on most runs.
# A REINDEX that fails (e.g. duplicates a UNIQUE index now sees) fails the job
# and leaves that database's version unrefreshed, so the next run retries it.
set -eu
. /opt/setup/lib.sh

PGPASSWORD=$(read_secret POSTGRES_PASSWORD)
export PGPASSWORD

wait_for_postgres

stale=$(psql -X -q -At -d postgres -c "
    SELECT datname FROM pg_database
    WHERE datallowconn
      AND datcollversion IS DISTINCT FROM pg_database_collation_actual_version(oid)
    ORDER BY datname")

if [ -z "$stale" ]; then
    echo "setup: collation versions match the OS — nothing to rebuild"
    exit 0
fi

for db in $stale; do
    echo "setup: $db — collation changed, rebuilding its indexes"
    psql -X -q -v ON_ERROR_STOP=1 -d "$db" -c "REINDEX DATABASE CONCURRENTLY"
    # REINDEX CONCURRENTLY skips the system catalogs; their text indexes use
    # the C collation (type name), so they are not affected.
    # Through stdin: psql quotes :"db" as an identifier there, never in -c.
    printf 'ALTER DATABASE :"db" REFRESH COLLATION VERSION;\n' \
        | psql -X -q -v ON_ERROR_STOP=1 -d "$db" -v db="$db"
    echo "setup: $db — done"
done
