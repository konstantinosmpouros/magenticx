"""The scheduler's firing ledger: schedule_fires

Revision ID: 0056_schedule_fires
Revises: 0055_user_mcp_servers
Create Date: 2026-11-29

One row per schedule slot that came due, for scheduled tasks and workflow
schedules alike (``kind``). The scheduler inserts it in the same transaction
that claims the schedule and advances its ``next_run_at``;
``UNIQUE (kind, schedule_id, scheduled_for)`` makes every slot fire at most
once, whatever overlaps. The sweeper re-fires claims that never started and
gives them up as ``abandoned``; the retention prune deletes old finished rows.

Hand-written so the constraint and index names are explicit. ``schedule_id``
points at ``scheduled_tasks.id`` or ``workflow_schedules.workflow_id``, so it
cannot be a foreign key; ``user_id`` cascades with the account.

Additive: one new table, nothing to backfill — fires before this release have
no ledger rows, and the schedules keep their own last-fire columns. Downgrade
drops the table, i.e. the fire history only; no schedule depends on it.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0056_schedule_fires"
down_revision: str | None = "0055_user_mcp_servers"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "schedule_fires",
        sa.Column("id", sa.String(), nullable=False),
        sa.Column("kind", sa.String(), nullable=False),
        sa.Column("schedule_id", sa.String(), nullable=False),
        sa.Column("user_id", sa.String(), nullable=False),
        sa.Column("scheduled_for", sa.DateTime(), nullable=False),
        sa.Column("status", sa.String(), server_default="claimed", nullable=False),
        sa.Column("attempts", sa.Integer(), server_default="1", nullable=False),
        sa.Column("claimed_at", sa.DateTime(), nullable=False),
        sa.Column("started_at", sa.DateTime(), nullable=True),
        sa.Column("finished_at", sa.DateTime(), nullable=True),
        sa.Column("run_id", sa.String(), nullable=True),
        sa.Column("error", sa.Text(), nullable=True),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("kind", "schedule_id", "scheduled_for", name="uq_schedule_fires_slot"),
        sa.CheckConstraint("kind IN ('task', 'workflow')", name="ck_schedule_fires_kind"),
        sa.CheckConstraint(
            "status IN ('claimed', 'started', 'done', 'failed', 'abandoned')",
            name="ck_schedule_fires_status",
        ),
    )
    op.create_index("ix_schedule_fires_user_id", "schedule_fires", ["user_id"])
    op.create_index("ix_schedule_fires_run_id", "schedule_fires", ["run_id"])
    op.create_index("ix_schedule_fires_status_claimed_at", "schedule_fires", ["status", "claimed_at"])


def downgrade() -> None:
    op.drop_index("ix_schedule_fires_status_claimed_at", table_name="schedule_fires")
    op.drop_index("ix_schedule_fires_run_id", table_name="schedule_fires")
    op.drop_index("ix_schedule_fires_user_id", table_name="schedule_fires")
    op.drop_table("schedule_fires")
