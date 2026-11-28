"""Approval modes (plan 39): a conversation's mode, the person's last mode, a scheduled task's mode

Revision ID: 0054_approval_modes
Revises: 0053_queued_messages_list
Create Date: 2026-11-28

Which tool calls ask first is now a mode, switchable at any time:
``always_ask`` · ``ask_changes`` · ``ask_selected`` · ``autopilot``.

* ``conversations.approval_mode`` — the conversation's mode; NULL until the
  person switches it (the run then starts in their last mode).
* ``user_preferences.last_approval_mode`` — the mode a new conversation starts
  in; NULL = never switched (``ask_changes``).
* ``scheduled_tasks.approval_mode`` — every fire's mode, chosen in the task's
  form. Existing tasks get ``ask_changes``, the closest to what they did before
  (changes and ``execute`` asked).

Additive only; the per-tool "Ask first" gates stay in
``user_agent_tool_prefs.requires_approval`` unchanged — ``false`` still means
"the person turned off a gate the agent's author set".
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0054_approval_modes"
down_revision: str | None = "0053_queued_messages_list"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_MODES = "'always_ask', 'ask_changes', 'ask_selected', 'autopilot'"


def upgrade() -> None:
    op.add_column("conversations", sa.Column("approval_mode", sa.String(), nullable=True))
    op.create_check_constraint(
        "ck_conversations_approval_mode", "conversations",
        f"approval_mode IS NULL OR approval_mode IN ({_MODES})",
    )
    op.add_column("user_preferences", sa.Column("last_approval_mode", sa.String(), nullable=True))
    op.create_check_constraint(
        "ck_user_preferences_last_approval_mode", "user_preferences",
        f"last_approval_mode IS NULL OR last_approval_mode IN ({_MODES})",
    )
    op.add_column(
        "scheduled_tasks",
        sa.Column("approval_mode", sa.String(), nullable=False, server_default="ask_changes"),
    )
    op.create_check_constraint(
        "ck_scheduled_tasks_approval_mode", "scheduled_tasks", f"approval_mode IN ({_MODES})",
    )


def downgrade() -> None:
    op.drop_constraint("ck_scheduled_tasks_approval_mode", "scheduled_tasks", type_="check")
    op.drop_column("scheduled_tasks", "approval_mode")
    op.drop_constraint("ck_user_preferences_last_approval_mode", "user_preferences", type_="check")
    op.drop_column("user_preferences", "last_approval_mode")
    op.drop_constraint("ck_conversations_approval_mode", "conversations", type_="check")
    op.drop_column("conversations", "approval_mode")
