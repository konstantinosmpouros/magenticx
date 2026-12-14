"""Migration ``0080_workflow_triggers`` against real Postgres (plan 50 R9).

Runs only when ``BRIDGE_PG_TEST_DSN`` names a Postgres maintenance database
(e.g. ``postgresql://postgres:pw@127.0.0.1:15499/postgres``); skipped
otherwise. Like the 0079 test, alembic runs as a subprocess on a throwaway
database:

* ``upgrade head`` creates ``workflow_triggers`` (CHECK on ``on``, cascade on
  the user), ``workflow_runs.triggered_by_run_id`` with its unique index (a
  source run fires a dependent once) and ``workflow_schedules.missed``
  (default ``once``, CHECK ``skip | once``);
* ``downgrade -1`` drops all three and leaves the runs;
* ``upgrade head`` again, and the ORM and the schema are in step for the three
  tables (alembic's autogenerate compare, types included).
"""
from __future__ import annotations

import os
import subprocess
import sys
import uuid
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext

from core.database import Base

try:
    import psycopg2
    from psycopg2 import errors as pg_errors
except ImportError:  # pragma: no cover - the bridge venv ships it
    psycopg2 = None

DSN = os.environ.get("BRIDGE_PG_TEST_DSN")
BRIDGE = Path(__file__).resolve().parents[3] / "magenticx" / "dialogue_bridge"

pytestmark = pytest.mark.skipif(not DSN or psycopg2 is None, reason="BRIDGE_PG_TEST_DSN is not set")

_TABLES = ("workflow_triggers", "workflow_runs", "workflow_schedules")


def _alembic(database_url: str, *args: str) -> subprocess.CompletedProcess:
    env = {**os.environ, "DATABASE_URL": database_url}
    return subprocess.run(
        [sys.executable, "-m", "alembic", *args], cwd=BRIDGE, env=env, capture_output=True, text=True, timeout=600,
    )


@pytest.fixture
def database():
    """A fresh database: ``(sync dsn, asyncpg url)``; dropped afterwards."""
    name = f"bridge_mig_{uuid.uuid4().hex[:8]}"
    admin = psycopg2.connect(DSN)
    admin.autocommit = True
    with admin.cursor() as cur:
        cur.execute(f'CREATE DATABASE "{name}"')
    base = DSN.rsplit("/", 1)[0]
    try:
        yield f"{base}/{name}", f"{base.replace('postgresql://', 'postgresql+asyncpg://', 1)}/{name}"
    finally:
        with admin.cursor() as cur:
            cur.execute(f'DROP DATABASE "{name}" WITH (FORCE)')
        admin.close()


def _connect(dsn: str):
    conn = psycopg2.connect(dsn)
    conn.autocommit = True
    return conn


def _columns(conn, table: str) -> set[str]:
    with conn.cursor() as cur:
        cur.execute("SELECT column_name FROM information_schema.columns WHERE table_name = %s", (table,))
        return {row[0] for row in cur.fetchall()}


def _insert_run(cur, user_id: str, workflow_id: str, triggered_by: str | None) -> str:
    run_id = str(uuid.uuid4())
    cur.execute(
        "INSERT INTO workflow_runs (id, user_id, workflow_id, workflow_name, status, inputs, thread_id, "
        "trigger_kind, triggered_by_run_id) VALUES (%s, %s, %s, 'Flow', 'succeeded', '{}', %s, %s, %s)",
        (run_id, user_id, workflow_id, str(uuid.uuid4()), "workflow" if triggered_by else "manual", triggered_by),
    )
    return run_id


def test_0080_up_down_up_and_in_step_with_the_orm(database):
    sync_dsn, url = database
    done = _alembic(url, "upgrade", "head")
    assert done.returncode == 0, done.stderr[-4000:]

    conn = _connect(sync_dsn)
    try:
        assert "triggered_by_run_id" in _columns(conn, "workflow_runs")
        assert "missed" in _columns(conn, "workflow_schedules")
        with conn.cursor() as cur:
            cur.execute("SELECT version_num FROM alembic_version")
            assert cur.fetchone()[0] == "0080_workflow_triggers"
            user_id = str(uuid.uuid4())
            cur.execute("INSERT INTO users (id, username, email) VALUES (%s, %s, %s)",
                        (user_id, f"u{user_id[:8]}", f"{user_id[:8]}@example.test"))
            cur.execute("INSERT INTO workflow_triggers (workflow_id, user_id, node_id, source_workflow_id) "
                        "VALUES ('wf-b', %s, 'start', 'wf-a')", (user_id,))
            cur.execute('SELECT "on", enabled FROM workflow_triggers')
            assert cur.fetchone() == ("succeeded", True)
            with pytest.raises(pg_errors.CheckViolation):
                cur.execute('UPDATE workflow_triggers SET "on" = %s', ("sometimes",))
            # A source run fires a dependent once; many manual runs stay fine.
            source = _insert_run(cur, user_id, "wf-a", None)
            _insert_run(cur, user_id, "wf-a", None)
            _insert_run(cur, user_id, "wf-b", source)
            _insert_run(cur, user_id, "wf-c", source)
            with pytest.raises(pg_errors.UniqueViolation):
                _insert_run(cur, user_id, "wf-b", source)
            cur.execute(
                "INSERT INTO workflow_schedules (workflow_id, user_id, node_id, schedule_kind, schedule_spec, inputs) "
                "VALUES ('wf-a', %s, 'start', 'interval', '{}', '{}')", (user_id,)
            )
            cur.execute("SELECT missed FROM workflow_schedules")
            assert cur.fetchone()[0] == "once"
            with pytest.raises(pg_errors.CheckViolation):
                cur.execute("UPDATE workflow_schedules SET missed = 'all'")
            # The user's rows go with the user.
            other = str(uuid.uuid4())
            cur.execute("INSERT INTO users (id, username, email) VALUES (%s, %s, %s)",
                        (other, f"u{other[:8]}", f"{other[:8]}@example.test"))
            cur.execute("INSERT INTO workflow_triggers (workflow_id, user_id, node_id, source_workflow_id) "
                        "VALUES ('wf-x', %s, 'start', 'wf-y')", (other,))
            cur.execute("DELETE FROM users WHERE id = %s", (other,))
            cur.execute("SELECT workflow_id FROM workflow_triggers")
            assert [row[0] for row in cur.fetchall()] == ["wf-b"]
    finally:
        conn.close()

    done = _alembic(url, "downgrade", "-1")
    assert done.returncode == 0, done.stderr[-4000:]
    conn = _connect(sync_dsn)
    try:
        assert _columns(conn, "workflow_triggers") == set()
        assert "triggered_by_run_id" not in _columns(conn, "workflow_runs")
        assert "missed" not in _columns(conn, "workflow_schedules")
        with conn.cursor() as cur:
            cur.execute("SELECT count(*) FROM workflow_runs")
            assert cur.fetchone()[0] == 4  # nothing deleted
            cur.execute("SELECT version_num FROM alembic_version")
            assert cur.fetchone()[0] == "0079_workflow_run_mode"
    finally:
        conn.close()

    done = _alembic(url, "upgrade", "head")
    assert done.returncode == 0, done.stderr[-4000:]
    engine = sa.create_engine(sync_dsn.replace("postgresql://", "postgresql+psycopg2://", 1))
    try:
        with engine.connect() as connection:
            context = MigrationContext.configure(connection, opts={"compare_type": True})
            diff = compare_metadata(context, Base.metadata)
    finally:
        engine.dispose()
    touching = [d for d in diff if any(table in repr(d) for table in _TABLES)]
    assert touching == []
