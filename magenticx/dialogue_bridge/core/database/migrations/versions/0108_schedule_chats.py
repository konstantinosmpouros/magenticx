"""Scheduled tasks as conversations: conversations.scheduled_task_id, scheduled_task_runs

Revision ID: 0108_schedule_chats
Revises: 0107_chat_allowed_tools
Create Date: 2026-12-31

A conversation says which schedule made it, so the sidebar can show it under
that schedule's row, and every run of a schedule (a fire, or "Run now") gets a
row of its own: until now a run was only the tag on its answer, and one that
could not start left nothing.

Both are filled from ``messages.scheduled_task_id``. Not every message with that
tag is a run: the answer to a background sub-agent's result (its parent is a
``task_notification``) carries it too, and a copy in a fork never ran, so it has
no ``streaming_status``.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0108_schedule_chats"
down_revision: str | None = "0107_chat_allowed_tools"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the table and the column, and fill them from the answers there are."""
    op.create_table(
        "scheduled_task_runs",
        sa.Column("id", sa.String(), nullable=False),
        sa.Column("task_id", sa.String(), nullable=False),
        sa.Column("user_id", sa.String(), nullable=False),
        sa.Column("message_id", sa.String(), nullable=True),
        sa.Column("by_hand", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("outcome", sa.String(), nullable=False),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint("outcome IN ('started', 'failed', 'skipped')", name="ck_scheduled_task_runs_outcome"),
        sa.ForeignKeyConstraint(["task_id"], ["scheduled_tasks.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["message_id"], ["messages.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("message_id", name="uq_scheduled_task_runs_message"),
    )
    op.create_index("ix_scheduled_task_runs_task_created", "scheduled_task_runs", ["task_id", "created_at"])
    op.create_index("ix_scheduled_task_runs_user_id", "scheduled_task_runs", ["user_id"])

    op.add_column("conversations", sa.Column("scheduled_task_id", sa.String(), nullable=True))
    op.create_foreign_key(
        "fk_conversations_scheduled_task_id",
        "conversations",
        "scheduled_tasks",
        ["scheduled_task_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index("ix_conversations_scheduled_task_id", "conversations", ["scheduled_task_id"])

    op.execute(
        """
        INSERT INTO scheduled_task_runs (id, task_id, user_id, message_id, by_hand, outcome, created_at)
        SELECT gen_random_uuid()::text, task.id, task.user_id, answer.id, false, 'started',
               COALESCE(answer.streaming_started_at, answer.created_at)
        FROM messages AS answer
        JOIN scheduled_tasks AS task ON task.id = answer.scheduled_task_id
        LEFT JOIN messages AS asked ON asked.id = answer.parent_message_id
        WHERE answer.sender = 'ai'
          AND answer.streaming_status IS NOT NULL
          AND asked.kind IS DISTINCT FROM 'task_notification'
        """
    )
    # The dates are left alone: this is no activity.
    op.execute(
        """
        UPDATE conversations
        SET scheduled_task_id = made.task_id
        FROM (
            SELECT DISTINCT ON (answer.conversation_id) answer.conversation_id, run.task_id
            FROM scheduled_task_runs AS run
            JOIN messages AS answer ON answer.id = run.message_id
            ORDER BY answer.conversation_id, run.created_at
        ) AS made
        WHERE conversations.id = made.conversation_id
          AND conversations.forked_parent_id IS NULL
          AND conversations.nested_parent_id IS NULL
        """
    )


def downgrade() -> None:
    """Drop them: the history of failed and by-hand runs goes, the conversations stay."""
    op.drop_index("ix_conversations_scheduled_task_id", table_name="conversations")
    op.drop_constraint("fk_conversations_scheduled_task_id", "conversations", type_="foreignkey")
    op.drop_column("conversations", "scheduled_task_id")
    op.drop_table("scheduled_task_runs")
