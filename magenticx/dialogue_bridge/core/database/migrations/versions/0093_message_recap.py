"""Keep a conversation's "where we left off" recap on the message it follows

Revision ID: 0093_message_recap
Revises: 0092_push_notifications
Create Date: 2026-12-27

``messages.recap``: NULL when none was written, the text once one was, and an
empty string after the user closed it. Additive, no backfill. Downgrade drops it.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0093_message_recap"
down_revision: str | None = "0092_push_notifications"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add ``messages.recap``."""
    op.add_column("messages", sa.Column("recap", sa.Text(), nullable=True))


def downgrade() -> None:
    """Drop ``messages.recap``."""
    op.drop_column("messages", "recap")
