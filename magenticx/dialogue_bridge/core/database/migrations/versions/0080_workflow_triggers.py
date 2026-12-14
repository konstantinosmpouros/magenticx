"""Workflow triggers (one workflow after another) and the schedule's missed-run policy

Revision ID: 0080_workflow_triggers
Revises: 0079_workflow_run_mode
Create Date: 2026-12-14

Plan 50 R9.

* ``workflow_triggers``: one row per workflow whose live spec starts with a
  ``trigger.workflow`` node — the workflow it waits for
  (``source_workflow_id``) and the outcome that fires it (``on``: ``succeeded``
  | ``failed`` | ``either``, ``ck_workflow_triggers_on``). Synced at Publish,
  deleted with the workflow, cascaded with the user.
  ``ix_workflow_triggers_user_source`` serves a finished run's lookup.
* ``workflow_runs.triggered_by_run_id``: the source run of a ``workflow`` fire
  (``trigger_kind`` gains ``workflow``; the column has no CHECK, so no
  constraint changes). ``uq_workflow_runs_triggered_by`` on
  ``(workflow_id, triggered_by_run_id)`` makes each source run fire a
  dependent at most once.
* ``workflow_schedules.missed``: ``once`` (default, today's behaviour: one
  catch-up fire for every slot missed while the scheduler was down) or
  ``skip`` (``ck_workflow_schedules_missed``).

Downgrade drops all three. Runs already started by a workflow trigger keep
``trigger_kind = 'workflow'`` (plain text, readable by the older code).
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0080_workflow_triggers"
down_revision: str | None = "0079_workflow_run_mode"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create ``workflow_triggers``, add ``triggered_by_run_id`` and ``missed``."""
    op.create_table(
        "workflow_triggers",
        sa.Column("workflow_id", sa.String(), primary_key=True),
        sa.Column("user_id", sa.String(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("node_id", sa.String(), nullable=False),
        sa.Column("source_workflow_id", sa.String(), nullable=False),
        sa.Column("on", sa.String(), server_default="succeeded", nullable=False),
        sa.Column("enabled", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint("\"on\" IN ('succeeded', 'failed', 'either')", name="ck_workflow_triggers_on"),
    )
    op.create_index("ix_workflow_triggers_user_source", "workflow_triggers", ["user_id", "source_workflow_id"])

    op.add_column("workflow_runs", sa.Column("triggered_by_run_id", sa.String(), nullable=True))
    op.create_index(
        "uq_workflow_runs_triggered_by",
        "workflow_runs",
        ["workflow_id", "triggered_by_run_id"],
        unique=True,
        postgresql_where=sa.text("triggered_by_run_id IS NOT NULL"),
    )

    op.add_column(
        "workflow_schedules", sa.Column("missed", sa.String(), server_default="once", nullable=False)
    )
    op.create_check_constraint("ck_workflow_schedules_missed", "workflow_schedules", "missed IN ('skip', 'once')")


def downgrade() -> None:
    """Drop ``missed``, ``triggered_by_run_id`` and ``workflow_triggers``."""
    op.drop_constraint("ck_workflow_schedules_missed", "workflow_schedules", type_="check")
    op.drop_column("workflow_schedules", "missed")
    op.drop_index("uq_workflow_runs_triggered_by", table_name="workflow_runs")
    op.drop_column("workflow_runs", "triggered_by_run_id")
    op.drop_index("ix_workflow_triggers_user_source", table_name="workflow_triggers")
    op.drop_table("workflow_triggers")
