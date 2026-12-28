"""Unread conversations: a mark on a conversation with an answer its person has not seen

Revision ID: 0097_conversation_unread
Revises: 0096_agent_message_tools
Create Date: 2026-12-28

``conversations.is_unread``, set when an answer ends and cleared when a screen
has the conversation in front. Additive: every existing conversation counts as
read. Downgrade drops the column.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0097_conversation_unread"
down_revision: str | None = "0096_agent_message_tools"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the column; existing rows are read."""
    op.add_column(
        "conversations",
        sa.Column("is_unread", sa.Boolean(), nullable=False, server_default="false"),
    )


def downgrade() -> None:
    """Drop it."""
    op.drop_column("conversations", "is_unread")
