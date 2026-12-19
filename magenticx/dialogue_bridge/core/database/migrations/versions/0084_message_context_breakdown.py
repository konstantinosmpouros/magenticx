"""What an answer's context was made of

Revision ID: 0084_message_context_breakdown
Revises: 0083_user_ui_language
Create Date: 2026-12-20

``messages.context_breakdown`` (``JSONB``, nullable): the main agent's last
model call of the answer, split into parts — ``[{"part", "tokens"}]`` for the
agent's instructions, the platform's sections, personalization, memory,
skills, sub-agents, built-in and MCP tool definitions, the user's messages,
the agent's replies, tool results and a compaction summary — adding up to
``context_tokens``. Measured by the agents service on the call's final payload
(``harness.middlewares.context_breakdown``); the context panel draws it.

No default, no backfill (an older answer has no breakdown and the panel shows
the total alone), no index (never filtered on).

Downgrade drops the column; the panel goes back to the total alone.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0084_message_context_breakdown"
down_revision: str | None = "0083_user_ui_language"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the nullable ``context_breakdown`` column."""
    op.add_column("messages", sa.Column("context_breakdown", postgresql.JSONB(), nullable=True))


def downgrade() -> None:
    """Drop it: the panel shows the total alone."""
    op.drop_column("messages", "context_breakdown")
