"""Push notifications: the phones that get them, and what is waiting to be sent

Revision ID: 0092_push_notifications
Revises: 0091_drop_improve_model
Create Date: 2026-12-26

``push_devices`` holds the address Google gave a phone, one per signed-in
session of the app. It hangs off ``user_sessions``: signing the phone out, from
anywhere, deletes the address with the session.

``notifications`` is an outbox: one row per thing to tell, written in the
transaction that made it true and sent a few seconds later. ``dedup_key`` keeps
a restart or a second replica from telling twice. Ids only, never content.

``user_preferences.notify_answers`` / ``notify_questions`` / ``notify_schedules``
/ ``notify_workflows`` are the switches in Settings, on by default.
``scheduled_tasks.notify`` is one schedule's own switch, and
``workflow_runs.notify`` a workflow's, copied when a run starts.

Additive, no backfill. Downgrade drops all of it.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0092_push_notifications"
down_revision: str | None = "0091_drop_improve_model"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_SWITCHES = (
    ("user_preferences", "notify_answers"),
    ("user_preferences", "notify_questions"),
    ("user_preferences", "notify_schedules"),
    ("user_preferences", "notify_workflows"),
    ("scheduled_tasks", "notify"),
    ("workflow_runs", "notify"),
)


def upgrade() -> None:
    """Create ``push_devices`` and ``notifications``; add the switches."""
    op.create_table(
        "push_devices",
        sa.Column("session_id", sa.String(), nullable=False),
        sa.Column("user_id", sa.String(), nullable=False),
        sa.Column("token", sa.String(length=1024), nullable=False),
        sa.Column("language", sa.String(length=16), nullable=True),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["session_id"], ["user_sessions.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("session_id"),
        sa.UniqueConstraint("token", name="uq_push_devices_token"),
    )
    op.create_index(op.f("ix_push_devices_user_id"), "push_devices", ["user_id"], unique=False)

    op.create_table(
        "notifications",
        sa.Column("id", sa.String(), nullable=False),
        sa.Column("user_id", sa.String(), nullable=False),
        sa.Column("kind", sa.String(length=16), nullable=False),
        sa.Column("failed", sa.Boolean(), nullable=False, server_default="false"),
        sa.Column("target_kind", sa.String(length=16), nullable=False),
        sa.Column("target_id", sa.String(length=64), nullable=False),
        sa.Column("conversation_id", sa.String(length=64), nullable=True),
        sa.Column("dedup_key", sa.String(length=200), nullable=False),
        sa.Column("status", sa.String(length=8), nullable=False, server_default="pending"),
        sa.Column("send_after", sa.DateTime(), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("error_code", sa.String(length=64), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint("kind IN ('needs_you', 'automation', 'answer')", name="ck_notifications_kind"),
        sa.CheckConstraint("status IN ('pending', 'sent', 'dropped', 'failed')", name="ck_notifications_status"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("dedup_key", name="uq_notifications_dedup_key"),
    )
    op.create_index(op.f("ix_notifications_user_id"), "notifications", ["user_id"], unique=False)
    op.create_index(op.f("ix_notifications_created_at"), "notifications", ["created_at"], unique=False)
    op.create_index(
        "ix_notifications_due",
        "notifications",
        ["send_after"],
        unique=False,
        postgresql_where=sa.text("status = 'pending'"),
        sqlite_where=sa.text("status = 'pending'"),
    )

    for table, name in _SWITCHES:
        op.add_column(table, sa.Column(name, sa.Boolean(), nullable=False, server_default="true"))


def downgrade() -> None:
    """Drop the switches and both tables."""
    for table, name in reversed(_SWITCHES):
        op.drop_column(table, name)
    op.drop_index("ix_notifications_due", table_name="notifications")
    op.drop_index(op.f("ix_notifications_created_at"), table_name="notifications")
    op.drop_index(op.f("ix_notifications_user_id"), table_name="notifications")
    op.drop_table("notifications")
    op.drop_index(op.f("ix_push_devices_user_id"), table_name="push_devices")
    op.drop_table("push_devices")
