"""The live page a user message is about: messages.page_ask

Revision ID: 0109_page_ask
Revises: 0108_schedule_chats
Create Date: 2027-01-01

Written by the ask bar of an open live page: the version on screen, where in it
the user was, and the element they picked (``schema/conversations/page_ask.py``).
NULL on every other message, so existing rows need nothing.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0109_page_ask"
down_revision: str | None = "0108_schedule_chats"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the nullable column: no table rewrite, no backfill."""
    op.add_column("messages", sa.Column("page_ask", postgresql.JSONB(), nullable=True))


def downgrade() -> None:
    """Drop it: the messages keep their words and lose what they pointed at."""
    op.drop_column("messages", "page_ask")
