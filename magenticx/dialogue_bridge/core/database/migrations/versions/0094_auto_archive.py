"""Archive a user's unused chats after the time they chose

Revision ID: 0094_auto_archive
Revises: 0093_message_recap
Create Date: 2026-12-27

``user_preferences.auto_archive_months``: 0 = never, else 1, 3 or 6. Starts at
1 for everybody, also for users with no row. Additive. Downgrade drops it.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0094_auto_archive"
down_revision: str | None = "0093_message_recap"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add ``user_preferences.auto_archive_months``."""
    op.add_column(
        "user_preferences", sa.Column("auto_archive_months", sa.Integer(), nullable=False, server_default="1")
    )


def downgrade() -> None:
    """Drop ``user_preferences.auto_archive_months``."""
    op.drop_column("user_preferences", "auto_archive_months")
