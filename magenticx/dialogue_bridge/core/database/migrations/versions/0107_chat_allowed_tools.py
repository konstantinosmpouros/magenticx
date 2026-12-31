"""Allow for this chat: conversations.allowed_tools

Revision ID: 0107_chat_allowed_tools
Revises: 0106_conversation_groups
Create Date: 2026-12-31

The tools the person allowed for one conversation from an approval card: a list
of tool keys (``server_id/tool``, or a built-in tool's name) that stop asking
there. On the conversation's own row, like its approval mode: the list is short,
read with every run and gone with the conversation.

Additive only: every conversation starts with none (NULL), so nothing to backfill.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0107_chat_allowed_tools"
down_revision: str | None = "0106_conversation_groups"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the column."""
    op.add_column("conversations", sa.Column("allowed_tools", postgresql.JSONB(astext_type=sa.Text()), nullable=True))


def downgrade() -> None:
    """Drop the column; every tool asks again."""
    op.drop_column("conversations", "allowed_tools")
