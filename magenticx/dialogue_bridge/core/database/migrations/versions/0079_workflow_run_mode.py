"""Workflow runs: test runs (mode, snapshot, start/stop step, fork source)

Revision ID: 0079_workflow_run_mode
Revises: 0078_mcp_catalogue_tools_preview
Create Date: 2026-12-14

Plan 50 R7. A workflow run is either ``live`` (a published version: "Run",
schedules) or a ``test`` run of the draft: the agents service snapshots the
draft into an immutable test snapshot and the run pins it
(``test_snapshot_id``), as a live run pins ``version_no``. A test run may
enter the graph at a step (``start_at``; Execute step, Run from here) and end
after one (``stop_at``); Run from here forks a finished run
(``forked_from_run_id``: a plain uuid, not a foreign key — the source run may
be pruned later and the fork keeps its history).

* ``mode text NOT NULL DEFAULT 'live'`` with ``ck_workflow_runs_mode``
  (``live | test``): every existing run is live.
* ``uq_workflow_runs_one_live`` (one queued/running/waiting run per workflow)
  now includes ``mode``: a test run has its own slot, so testing never waits
  on — or blocks — a live run parked on an approval, and vice versa. The
  per-user cap on active runs counts both.
* ``ix_workflow_runs_user_workflow_mode_created`` serves the run list
  filtered by mode and the per-mode retention.

``trigger_kind`` is unchanged here (R9 adds ``workflow``).

Downgrade deletes nothing: it cancels the test runs still in flight (without
``mode`` the old one-run index could not be rebuilt over a live and a test run
of the same workflow), then drops the columns. Finished test runs stay as
plain runs with no ``version_no``.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0079_workflow_run_mode"
down_revision: str | None = "0078_mcp_catalogue_tools_preview"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_LIVE = "status IN ('queued', 'running', 'waiting')"


def upgrade() -> None:
    """Add the test-run columns, the mode CHECK and index, and the per-mode one-run index."""
    op.add_column("workflow_runs", sa.Column("mode", sa.String(), server_default="live", nullable=False))
    op.add_column("workflow_runs", sa.Column("test_snapshot_id", sa.Uuid(as_uuid=False), nullable=True))
    op.add_column("workflow_runs", sa.Column("start_at", sa.Text(), nullable=True))
    op.add_column("workflow_runs", sa.Column("stop_at", sa.Text(), nullable=True))
    op.add_column("workflow_runs", sa.Column("forked_from_run_id", sa.Uuid(as_uuid=False), nullable=True))
    op.create_check_constraint("ck_workflow_runs_mode", "workflow_runs", "mode IN ('live', 'test')")
    op.create_index(
        "ix_workflow_runs_user_workflow_mode_created",
        "workflow_runs",
        ["user_id", "workflow_id", "mode", sa.text("created_at DESC")],
    )
    op.drop_index("uq_workflow_runs_one_live", table_name="workflow_runs")
    op.create_index(
        "uq_workflow_runs_one_live",
        "workflow_runs",
        ["user_id", "workflow_id", "mode"],
        unique=True,
        postgresql_where=sa.text(_LIVE),
    )


def downgrade() -> None:
    """Cancel in-flight test runs, restore the one-run-per-workflow index, drop the columns."""
    op.execute(
        "UPDATE workflow_runs SET status = 'cancelled', error = 'Cancelled by a database downgrade.', "
        "finished_at = now(), updated_at = now() "
        f"WHERE mode = 'test' AND {_LIVE}"
    )
    op.drop_index("uq_workflow_runs_one_live", table_name="workflow_runs")
    op.create_index(
        "uq_workflow_runs_one_live",
        "workflow_runs",
        ["user_id", "workflow_id"],
        unique=True,
        postgresql_where=sa.text(_LIVE),
    )
    op.drop_index("ix_workflow_runs_user_workflow_mode_created", table_name="workflow_runs")
    op.drop_constraint("ck_workflow_runs_mode", "workflow_runs", type_="check")
    op.drop_column("workflow_runs", "forked_from_run_id")
    op.drop_column("workflow_runs", "stop_at")
    op.drop_column("workflow_runs", "start_at")
    op.drop_column("workflow_runs", "test_snapshot_id")
    op.drop_column("workflow_runs", "mode")
