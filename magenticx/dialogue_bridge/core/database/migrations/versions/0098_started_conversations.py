"""Conversations an agent started: which answer did, and whether the result went back

Revision ID: 0098_started_conversations
Revises: 0097_conversation_unread
Create Date: 2026-12-28

Two columns on ``conversations``: ``started_by_message_id`` (the answer whose
agent opened it, plan 57; NULL for every other conversation) and
``start_result_at`` (when its result was given back there, once). Additive.
Downgrade drops both: the conversations stay, as ordinary nested ones.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0098_started_conversations"
down_revision: str | None = "0097_conversation_unread"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_FK = "conversations_started_by_message_id_fkey"
_INDEX = "ix_conversations_started_by_message_id"


def upgrade() -> None:
    """Add the columns, the foreign key and its index."""
    op.add_column("conversations", sa.Column("started_by_message_id", sa.String(), nullable=True))
    op.add_column("conversations", sa.Column("start_result_at", sa.DateTime(), nullable=True))
    op.create_foreign_key(_FK, "conversations", "messages", ["started_by_message_id"], ["id"], ondelete="SET NULL")
    op.create_index(_INDEX, "conversations", ["started_by_message_id"])


def downgrade() -> None:
    """Drop them."""
    op.drop_index(_INDEX, table_name="conversations")
    op.drop_constraint(_FK, "conversations", type_="foreignkey")
    op.drop_column("conversations", "start_result_at")
    op.drop_column("conversations", "started_by_message_id")
