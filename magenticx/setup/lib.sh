#!/bin/sh
# Helpers shared by the setup steps (sourced, never run on its own).

# read_secret NAME → the content of the file in $NAME_FILE (a Swarm secret on
# Dennis), else the value of $NAME (local .env). Exits the step if both are empty.
read_secret() {
    file_var="${1}_FILE"
    file_path=$(printenv "$file_var" || true)
    if [ -n "$file_path" ]; then
        value=$(cat "$file_path")
    else
        value=$(printenv "$1" || true)
    fi
    if [ -z "$value" ]; then
        echo "setup: $1 (or $file_var) is not set" >&2
        exit 1
    fi
    printf '%s' "$value"
}

# wait_for_postgres → returns once Postgres (the libpq env: PGHOST, …) accepts
# connections; Swarm has no depends_on, so it may still be starting.
wait_for_postgres() {
    tries=0
    until pg_isready -q -d postgres; do
        tries=$((tries + 1))
        if [ "$tries" -ge 60 ]; then
            echo "setup: Postgres did not become ready" >&2
            exit 1
        fi
        sleep 2
    done
}
