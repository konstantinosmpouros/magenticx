"""Nested conversations: a conversation opened from another one with ``/btw``

Revision ID: 0095_nested_conversations
Revises: 0094_auto_archive
Create Date: 2026-12-27

``conversations.nested_parent_id`` (the conversation it was opened from, which
it is deleted with) and ``nested_message_id`` (the message it was opened at).
Additive: every existing conversation stays a top-level one. Downgrade drops
the columns, so nested conversations become top-level ones.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0095_nested_conversations"
down_revision: str | None = "0094_auto_archive"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the two columns, their foreign keys and indexes."""
    op.add_column("conversations", sa.Column("nested_parent_id", sa.String(), nullable=True))
    op.add_column("conversations", sa.Column("nested_message_id", sa.String(), nullable=True))
    op.create_foreign_key(
        "conversations_nested_parent_id_fkey", "conversations", "conversations",
        ["nested_parent_id"], ["id"], ondelete="CASCADE",
    )
    op.create_foreign_key(
        "conversations_nested_message_id_fkey", "conversations", "messages",
        ["nested_message_id"], ["id"], ondelete="SET NULL",
    )
    op.create_index("ix_conversations_nested_parent_id", "conversations", ["nested_parent_id"])
    op.create_index("ix_conversations_nested_message_id", "conversations", ["nested_message_id"])


def downgrade() -> None:
    """Drop them."""
    op.drop_index("ix_conversations_nested_message_id", table_name="conversations")
    op.drop_index("ix_conversations_nested_parent_id", table_name="conversations")
    op.drop_constraint("conversations_nested_message_id_fkey", "conversations", type_="foreignkey")
    op.drop_constraint("conversations_nested_parent_id_fkey", "conversations", type_="foreignkey")
    op.drop_column("conversations", "nested_message_id")
    op.drop_column("conversations", "nested_parent_id")
