"""Migration ``0079_workflow_run_mode`` against real Postgres (plan 50 R7).

Runs only when ``BRIDGE_PG_TEST_DSN`` names a Postgres maintenance database
(e.g. ``postgresql://postgres:pw@127.0.0.1:15497/postgres``); skipped
otherwise. A throwaway database is created, then alembic runs as a subprocess
(as the bridge's lifespan does) with ``DATABASE_URL`` pointed at it:

* ``upgrade 0079_workflow_run_mode`` adds ``mode`` (default ``live``, CHECK ``live | test``),
  ``test_snapshot_id`` / ``forked_from_run_id`` (uuid), ``start_at`` /
  ``stop_at``, the mode index, and makes the one-run index per mode — a live
  and a test run of one workflow may both be in flight, two of one mode not;
* ``downgrade -1`` deletes nothing: it cancels in-flight test runs, restores
  the one-run-per-workflow index and drops the columns;
* ``upgrade head`` again, and the ORM and the schema are in step for
  ``workflow_runs`` (alembic's autogenerate compare, types included). Not
  ``alembic check`` itself: on Postgres it crashes before this migration, on
  an older JSON server-default comparison (``'{}'::json = '{}'``).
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


def _columns(conn) -> set[str]:
    with conn.cursor() as cur:
        cur.execute("SELECT column_name FROM information_schema.columns WHERE table_name = 'workflow_runs'")
        return {row[0] for row in cur.fetchall()}


def _insert_run(cur, user_id: str, *, mode: str | None, status: str = "running", snapshot: str | None = None) -> str:
    run_id = str(uuid.uuid4())
    columns = "id, user_id, workflow_id, workflow_name, status, inputs, thread_id"
    values = [run_id, user_id, "wf-1", "Flow", status, "{}", str(uuid.uuid4())]
    if mode is not None:
        columns += ", mode, test_snapshot_id"
        values += [mode, snapshot]
    placeholders = ", ".join(["%s"] * len(values))
    cur.execute(f"INSERT INTO workflow_runs ({columns}) VALUES ({placeholders})", values)  # nosec B608
    return run_id


def test_0079_up_down_up_and_in_step_with_the_orm(database):
    sync_dsn, url = database
    done = _alembic(url, "upgrade", "0079_workflow_run_mode")
    assert done.returncode == 0, done.stderr[-4000:]

    conn = psycopg2.connect(sync_dsn)
    conn.autocommit = True
    try:
        assert {"mode", "test_snapshot_id", "start_at", "stop_at", "forked_from_run_id"} <= _columns(conn)
        with conn.cursor() as cur:
            cur.execute("SELECT version_num FROM alembic_version")
            assert cur.fetchone()[0] == "0079_workflow_run_mode"
            cur.execute("SELECT data_type FROM information_schema.columns "
                        "WHERE table_name = 'workflow_runs' AND column_name = 'test_snapshot_id'")
            assert cur.fetchone()[0] == "uuid"
            user_id = str(uuid.uuid4())
            cur.execute("INSERT INTO users (id, username, email) VALUES (%s, %s, %s)",
                        (user_id, f"u{user_id[:8]}", f"{user_id[:8]}@example.test"))
            live = _insert_run(cur, user_id, mode=None)  # the default is live
            cur.execute("SELECT mode FROM workflow_runs WHERE id = %s", (live,))
            assert cur.fetchone()[0] == "live"
            test = _insert_run(cur, user_id, mode="test", snapshot=str(uuid.uuid4()))
            cur.execute("INSERT INTO workflow_run_events (run_id, seq, type, payload) VALUES (%s, 1, 'X', '{}')",
                        (test,))
            # A second in-flight run of the same mode is refused; another mode is fine.
            with pytest.raises(pg_errors.UniqueViolation):
                _insert_run(cur, user_id, mode="test", snapshot=str(uuid.uuid4()))
            with pytest.raises(pg_errors.CheckViolation):
                _insert_run(cur, user_id, mode="dry", status="succeeded")
            with pytest.raises(pg_errors.InvalidTextRepresentation):
                _insert_run(cur, user_id, mode="test", status="succeeded", snapshot="not-a-uuid")
    finally:
        conn.close()

    done = _alembic(url, "downgrade", "-1")
    assert done.returncode == 0, done.stderr[-4000:]
    conn = psycopg2.connect(sync_dsn)
    conn.autocommit = True
    try:
        assert not ({"mode", "test_snapshot_id", "start_at", "stop_at", "forked_from_run_id"} & _columns(conn))
        with conn.cursor() as cur:
            cur.execute("SELECT id, status FROM workflow_runs ORDER BY created_at")
            assert dict(cur.fetchall()) == {live: "running", test: "cancelled"}  # nothing deleted
            cur.execute("SELECT count(*) FROM workflow_run_events")
            assert cur.fetchone()[0] == 1
            cur.execute("SELECT version_num FROM alembic_version")
            assert cur.fetchone()[0] == "0078_mcp_catalogue_tools_preview"
            with pytest.raises(pg_errors.UniqueViolation):  # one in-flight run per workflow again
                _insert_run(cur, user_id, mode=None)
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
    touching = [d for d in diff if "workflow_runs" in repr(d)]
    assert touching == []
